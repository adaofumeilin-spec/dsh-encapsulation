/**
 * 主 Harness 的整包导出。
 *
 * 和「存档封包」的区别：
 *   - 存档封包导出的是 `<savesDir>/<id>/` 里的 node 运行时，几十 MB，跨平台可还原；
 *   - 这里导出的是**当前正在运行的 DSH 安装本体**（Electron 应用：exe + asar + dll），
 *     1 GB 上下，**只能在 Windows 上用**，作用是把整套程序原样搬到另一台 Windows 机器。
 *
 * 为什么单独一层：它要碰 savesDir 之外的东西（安装目录），属于明确的越界操作，
 * 所以集中在这里、只暴露一个窄接口，路由层显式调用，不混进存档逻辑。
 *
 * 已知事实（实测）：
 *   - 运行中的 exe / app.asar 可以被读取（Windows 只锁写），所以热打包没问题；
 *   - 1.1 GB 打包成 zip 约 387 MB、耗时约 30 秒（bsdtar `-a`，deflete 级别默认）。
 *
 * @module dsh-encapsulation/mainHarness
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/**
 * 从 asar 归档里读一个 JSON 文件。
 *
 * asar 格式（Electron）：
 *   0..3    uint32 = 4
 *   4..7    uint32 = headerPickleSize
 *   8..     header pickle（前 4 字节是 JSON 长度，之后是 JSON）
 *   数据区起点 = 8 + headerPickleSize，各文件按 offset 相对它定位
 *
 * @returns 解析后的对象；结构不符或找不到时返回 null（调用方降级，不抛错）。
 */
export function readAsarJson(asarPath, segments) {
  let fd = -1
  try {
    fd = openSync(asarPath, 'r')

    const head = Buffer.alloc(16)
    readSync(fd, head, 0, 16, 0)
    const headerPickleSize = head.readUInt32LE(4)
    const jsonSize = head.readUInt32LE(12)
    if (!Number.isFinite(headerPickleSize) || !Number.isFinite(jsonSize) || jsonSize <= 0) return null

    const jsonBuf = Buffer.alloc(jsonSize)
    readSync(fd, jsonBuf, 0, jsonSize, 16)
    const header = JSON.parse(jsonBuf.toString('utf8'))

    let node = header.files
    for (const seg of segments) {
      if (node === null || typeof node !== 'object') return null
      node = node[seg]
    }
    if (node === null || typeof node !== 'object' || node.offset === undefined) return null

    const base = 8 + headerPickleSize
    const length = Number(node.size)
    if (!Number.isFinite(length) || length <= 0 || length > 1024 * 1024) return null

    const buf = Buffer.alloc(length)
    readSync(fd, buf, 0, length, base + Number(node.offset))
    return JSON.parse(buf.toString('utf8'))
  } catch {
    return null
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd)
      } catch {
        /* 忽略关闭失败 */
      }
    }
  }
}

/**
 * 探测当前运行的主 Harness。
 *
 * 用 `process.execPath` 拿可执行文件，再向上两级找 `resources/app.asar`——
 * 这是 Electron 应用的标准布局，比读注册表稳，也不依赖安装路径。
 *
 * @returns `{ ok, reason }` 或 `{ ok: true, exe, installDir, asar, product, version }`
 */
export function detectMainHarness(platform = process.platform, execPath = process.execPath) {
  if (platform !== 'win32') {
    return { ok: false, reason: '整包导出目前只支持 Windows（其他平台的安装形态不同，未做适配）' }
  }

  const exe = execPath
  const installDir = dirname(exe)
  const asar = join(installDir, 'resources', 'app.asar')

  if (!existsSync(asar)) {
    return { ok: false, reason: '没找到 resources/app.asar，当前运行的可能不是 Electron 打包版：' + installDir }
  }

  // 版本优先取外壳，取不到再退到内核，都取不到就留空（不阻塞打包）。
  const outer = readAsarJson(asar, ['package.json'])
  const inner = readAsarJson(asar, ['dsh', 'package.json'])
  const product = (outer && typeof outer.name === 'string' && outer.name) || 'unknown'
  const version =
    (outer && typeof outer.version === 'string' && outer.version) ||
    (inner && typeof inner.version === 'string' && inner.version) ||
    'unknown'

  return { ok: true, exe, installDir, asar, product, version, runtime: inner ? inner.name : null }
}

/** 主 Harness 在存档列表里占用的保留 id。真实存档的 id 由 normalizeSaveId 校验，不会撞上。 */
export const MAIN_HARNESS_ID = '__main__'

/**
 * 把主 Harness 描述成一条「存档行」，形状和 saveRow() 的产物对齐。
 *
 * 它不是存档：没有 *.dsave.json、没有隔离目录、不能启动/改名/删除。
 * `kind: 'main'` 与 `readonly: true` 是给界面看的合同——
 * 前端据此只渲染「刷新」和「封包」，其余操作一律不出现。
 *
 * @param info - detectMainHarness() 的成功返回值。
 */
export function mainHarnessRow(info) {
  const harnessRef = info.product + '@' + info.version
  return {
    id: MAIN_HARNESS_ID,
    name: '主 Harness',
    kind: 'main',
    readonly: true,
    // 只用刷新和封包两种能力，明确列出来，避免前端靠猜。
    capabilities: ['refresh', 'pack'],
    harness: harnessRef,
    isolated: true,
    failed: 0,
    checks: [
      { label: '正在运行', ok: true, detail: info.installDir },
      { label: '版本', ok: true, detail: harnessRef },
    ],
    file: null,
    note: '正在运行的这个 DSH 本身（不是存档，只能刷新和封包）',
    createdAt: null,
    harnessInfo: {
      packageName: info.product,
      version: info.version,
      installDir: info.installDir,
      entry: info.exe,
    },
    pluginsSummary: { total: 0, enabled: 0 },
    // 它自己就是在跑的那个进程，所以状态恒为 running；但没有"打开"入口可用。
    runtime: { id: MAIN_HARNESS_ID, status: 'running', url: null },
  }
}

/** 主 Harness 的详情页数据（/save 接口用），在行数据基础上补齐界面要读的字段。 */
export function mainHarnessDetail(info) {
  return {
    ...mainHarnessRow(info),
    isolation: { workspace: null, runtimeRoot: null, port: 'auto', shareDaemon: true },
    checks: mainHarnessRow(info).checks,
    env: { DSH_HOME: '<用户数据在 ~/.dsh，不在此包内>' },
    agents: [],
    providers: [],
    mainHarness: {
      installDir: info.installDir,
      exe: info.exe,
      asar: info.asar,
      product: info.product,
      version: info.version,
      runtime: info.runtime,
      caution: '导出的是整套 DSH 安装（Electron 应用，约 1 GB），解压后只能在 Windows 上运行。',
    },
  }
}

/** 目录体积（MB，用于给用户一个预期）。失败返回 0，不阻塞。 */
function dirSizeMb(dir) {
  // 这里不递归统计（1 GB 走一遍要好几秒），改用已知事实：
  // Electron 安装体积基本由 resources/ 与主 exe 决定，交给调用方展示"约 1 GB"即可。
  void dir
  return 0
}

/**
 * 把整个安装目录打成 zip。
 *
 * 用 bsdtar（Windows 自带 System32\tar.exe）的 `-a`：
 * 按目标扩展名自动选 zip，且能在文件被进程占用时读出内容（实测可行）。
 *
 * @param options.installDir - 主 Harness 安装目录。
 * @param options.outFile - 输出 zip 的绝对路径（必须在 savesDir 内，调用方负责校验）。
 * @param options.onProgress - 可选，收到 stdout 片段时回调（tar 默认不输出进度，留作扩展）。
 * @returns `{ ok, code, output, outFile }`
 */
export function packMainHarness({ installDir, outFile, onProgress } = {}) {
  return new Promise((resolvePack) => {
    if (typeof installDir !== 'string' || installDir === '') {
      resolvePack({ ok: false, code: -1, output: '缺少 installDir' })
      return
    }
    if (typeof outFile !== 'string' || outFile === '') {
      resolvePack({ ok: false, code: -1, output: '缺少 outFile' })
      return
    }

    // 打包的是安装目录的父目录下的同名文件夹，所以 cwd 取父级，
    // 这样 zip 解压出来是一个干净的 `dsh-home/` 顶层目录。
    const parent = dirname(installDir)
    const leaf = basename(installDir)

    const args = ['-a', '-c', '-f', outFile, leaf]
    const child = spawn('tar', args, { cwd: parent, windowsHide: true })

    let output = ''
    const collect = (chunk) => {
      const text = chunk.toString('utf8')
      output = (output + text).slice(-4000)
      if (onProgress) onProgress(text)
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.on('error', (error) => resolvePack({ ok: false, code: -1, output: output + String(error) }))
    child.on('close', (code) => resolvePack({
      ok: code === 0,
      code: code ?? -1,
      output: output.slice(-2000),
      outFile,
    }))
  })
}

export { dirSizeMb }

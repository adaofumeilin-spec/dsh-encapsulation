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
import * as nodeFs from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

/**
 * 拿到「不被 asar 补丁干扰」的 fs。
 *
 * 为什么需要：Electron 会给 `fs` 打补丁，把任何以 `.asar` 结尾的路径当成**归档内部**来解析，
 * 于是 `openSync('.../app.asar')` 根本读不到这个文件本身——这正是版本号显示成 `unknown` 的元凶。
 * Electron 为此提供了 `original-fs`（未打补丁的原始实现）；纯 node 环境下没有这个模块，
 * 直接回退到普通 fs。
 */
let rawFsCache = null
function rawFs() {
  if (rawFsCache !== null) return rawFsCache
  try {
    rawFsCache = require('original-fs')
  } catch {
    rawFsCache = nodeFs
  }
  return rawFsCache
}

/**
 * Windows 上给 asar 路径加 `\\?\` 长路径前缀。
 * 这一层是双保险：即使拿到的 fs 仍带 asar 补丁，这种形式也能绕开它的路径规范化。
 */
function asarOpenPath(p) {
  if (process.platform !== 'win32') return p
  const win = String(p).replace(/\//g, '\\')
  return win.startsWith('\\\\?\\') ? win : '\\\\?\\' + win
}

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
  const fs = rawFs()
  let fd = -1
  try {
    fd = fs.openSync(asarOpenPath(asarPath), 'r')

    const head = Buffer.alloc(16)
    fs.readSync(fd, head, 0, 16, 0)
    const headerPickleSize = head.readUInt32LE(4)
    const jsonSize = head.readUInt32LE(12)
    if (!Number.isFinite(headerPickleSize) || !Number.isFinite(jsonSize) || jsonSize <= 0) return null

    const jsonBuf = Buffer.alloc(jsonSize)
    fs.readSync(fd, jsonBuf, 0, jsonSize, 16)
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
    fs.readSync(fd, buf, 0, length, base + Number(node.offset))
    return JSON.parse(buf.toString('utf8'))
  } catch {
    return null
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd)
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

  // 用未打补丁的 fs 判断，避免 Electron 把 app.asar 当目录而总是返回 true
  if (!rawFs().existsSync(asarOpenPath(asar))) {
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

/**
 * 读主 Harness 实际装着的第三方插件。
 *
 * 主 Harness 的插件清单在 **profile** 里（`~/.dsh/profiles/<name>/package.json` 的 dependencies），
 * 不在 savesDir——所以单独走一路，不能复用 store.readPlugins()。
 *
 * 怎么认定"当前 profile"：哪个 profile 装了本插件，哪个就是当前这个。
 * 这比猜 `DSH_PROFILE` 环境变量稳，也不依赖目录顺序。
 *
 * @returns `{ profile, plugins, total, enabled }`；读不到时返回空集而不是抛错。
 */
export function readMainHarnessPlugins(home = homedir()) {
  const empty = { profile: null, plugins: [], total: 0, enabled: 0 }
  const fs = nodeFs
  try {
    const profilesDir = join(home, '.dsh', 'profiles')
    if (!fs.existsSync(profilesDir)) return empty

    for (const name of fs.readdirSync(profilesDir)) {
      const pkgFile = join(profilesDir, name, 'package.json')
      if (!fs.existsSync(pkgFile)) continue

      let pkg
      try {
        pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
      } catch {
        continue
      }

      const deps = (pkg && pkg.dependencies) || {}
      // 装了本插件的那份 profile，就是用户此刻在用的那份
      if (!deps['dsh-encapsulation']) continue

      // 排掉 @deepseek-ai/* 的内核包，剩下的才是用户自己装的插件
      const plugins = Object.entries(deps)
        .filter(([id]) => !id.startsWith('@deepseek-ai/'))
        .map(([id, spec]) => ({ id, name: id, spec: String(spec), enabled: true }))

      return { profile: name, plugins, total: plugins.length, enabled: plugins.length }
    }
    return empty
  } catch {
    return empty
  }
}

/**
 * 递归统计目录体积（字节）。超过 maxEntries 就放弃，避免在超大目录上卡住。
 * 只用于给界面显示"这个插件的数据有多大"，精度不重要，不抛错。
 */
function dirSizeBytes(dir, maxEntries = 5000) {
  let total = 0
  let count = 0
  const stack = [dir]
  try {
    while (stack.length > 0 && count < maxEntries) {
      const current = stack.pop()
      for (const entry of nodeFs.readdirSync(current, { withFileTypes: true })) {
        count += 1
        if (count >= maxEntries) break
        const full = join(current, entry.name)
        try {
          if (entry.isDirectory()) stack.push(full)
          else total += nodeFs.statSync(full).size
        } catch {
          /* 单个文件读不到就跳过 */
        }
      }
    }
  } catch {
    /* 目录读不到就按已知部分算 */
  }
  return total
}

/**
 * 列出 `~/.dsh/data/` 下每个插件的数据目录。
 *
 * 这是**打包时最需要用户逐个确认**的部分：插件自己的设置（包括用户在里面填的 API Key）
 * 都落在这里，全量带走有泄露风险。
 *
 * @returns `{ name, bytes }[]`，按体积降序；目录不存在时返回空数组。
 */
export function listDataPlugins(homeDir = homedir()) {
  const dataDir = join(homeDir, '.dsh', 'data')
  if (!nodeFs.existsSync(dataDir)) return []
  try {
    return nodeFs
      .readdirSync(dataDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, bytes: dirSizeBytes(join(dataDir, entry.name)) }))
      .sort((a, b) => b.bytes - a.bytes)
  } catch {
    return []
  }
}

/**
 * 生成「只声明了选中插件」的 profile package.json 内容。
 *
 * 为什么需要：把包分享给别人时，对方可能只需要其中几个插件。
 * 但插件代码在 node_modules（已被排除），包里留下的只是**依赖声明**——
 * 接收者 `pnpm install` 时会按这份声明去装，所以过滤声明就等价于"只装这些"。
 *
 * 两条硬规则：
 *   - `dsh-encapsulation` 永远保留：它是进入这个界面的入口，去掉后对方装完也打不开面板。
 *   - `dsh.profile.bundles` 不动：那是 DSH 内核的装配顺序，动一下整个 profile 起不来。
 *
 * @param profileDir - `~/.dsh/profiles/<name>` 目录。
 * @param keepPlugins - 要保留的第三方插件名；`null` 表示全保留。
 * @returns 过滤后的 JSON 文本；读不到原文件时返回 null（调用方跳过过滤）。
 */
export function buildFilteredProfilePackage(profileDir, keepPlugins) {
  const pkgFile = join(profileDir, 'package.json')
  let pkg
  try {
    pkg = JSON.parse(nodeFs.readFileSync(pkgFile, 'utf8'))
  } catch {
    return null
  }
  if (keepPlugins === null || keepPlugins === undefined) return null

  const deps = (pkg && pkg.dependencies) || {}
  const keep = new Set(Array.isArray(keepPlugins) ? keepPlugins : [])
  // 入口插件必须在，否则对方装完看不到「存档管理」
  keep.add('dsh-encapsulation')

  const filtered = {}
  for (const [id, spec] of Object.entries(deps)) {
    if (keep.has(id)) filtered[id] = spec
  }
  pkg.dependencies = filtered
  return JSON.stringify(pkg, null, 2) + '\n'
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
  const installed = readMainHarnessPlugins()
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
      { label: '已装插件', ok: true, detail: String(installed.total) + ' 个（来自 profile ' + String(installed.profile) + '）' },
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
    pluginsSummary: { total: installed.total, enabled: installed.enabled },
    profile: installed.profile,
    // 它自己就是在跑的那个进程，所以状态恒为 running；但没有"打开"入口可用。
    runtime: { id: MAIN_HARNESS_ID, status: 'running', url: null },
  }
}

/** 读当前 profile 声明的插件清单（dependencies），给打包勾选用。 */
export function readDeclaredPlugins(homeDir = homedir()) {
  const active = readMainHarnessPlugins(homeDir)
  if (!active.profile) return []
  try {
    const pkgFile = join(homeDir, '.dsh', 'profiles', active.profile, 'package.json')
    const pkg = JSON.parse(nodeFs.readFileSync(pkgFile, 'utf8'))
    const deps = (pkg && pkg.dependencies) || {}
    return Object.entries(deps)
      .filter(([id]) => !id.startsWith('@deepseek-ai/'))
      .map(([id, spec]) => ({ id, spec: String(spec) }))
      .sort((a, b) => a.id.localeCompare(b.id))
  } catch {
    return []
  }
}

/** 主 Harness 的详情页数据（/save 接口用），在行数据基础上补齐界面要读的字段。 */
export function mainHarnessDetail(info) {
  const row = mainHarnessRow(info)
  const installed = readMainHarnessPlugins()
  return {
    ...row,
    isolation: { workspace: null, runtimeRoot: null, port: 'auto', shareDaemon: true },
    env: { DSH_HOME: '<用户数据在 ~/.dsh，不在此包内>' },
    agents: [],
    providers: [],
    // 详情页的「插件」标签读这个；形状与 store.readPlugins() 的结果保持一致
    plugins: installed.plugins,
    // 打包时可勾选的插件数据（data/ 下的目录），界面直接用这个渲染多选列表
    dataPlugins: listDataPlugins(),
    // 当前 profile 声明的插件（要装到新机器上的那些），打包时可按需裁剪
    declaredPlugins: readDeclaredPlugins(),
    mainHarness: {
      installDir: info.installDir,
      exe: info.exe,
      asar: info.asar,
      product: info.product,
      version: info.version,
      runtime: info.runtime,
      profile: installed.profile,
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
/**
 * 把整个安装目录（可选带上用户数据）打成 zip。
 *
 * 用 bsdtar（Windows 自带 System32\tar.exe）的 `-a`：按目标扩展名自动选 zip，
 * 且能在文件被进程占用时读出内容（实测可行）。
 * 多个 `-C` 让"程序目录"和"用户数据目录"分别从各自的父目录进包，不必先复制 1 GB。
 *
 * includeUserData：
 *   - false      只打程序（约 387 MB）
 *   - 'essential' 程序 + 用户数据里真正需要迁移的部分（profiles / sessions / data / 凭据），
 *                 排除 dsh-runtimes（运行时缓存）、cache、logs、dsh-ops 这类可重建的内容
 *   - 'all'      程序 + 整个 ~/.dsh（约 1.5 GB，压缩后仍很大）
 *
 * @param options.installDir - 主 Harness 安装目录。
 * @param options.outFile - 输出 zip 的绝对路径（必须在 savesDir 内，调用方负责校验）。
 * @param options.includeUserData - 见上。
 * @param options.homeDir - 用户主目录，测试可注入。
 * @param options.onProgress - 收到 stdout 片段时回调（tar 默认不输出进度，留作扩展）。
 * @returns `{ ok, code, output, outFile, includeUserData }`
 */
export function packMainHarness({
  installDir,
  outFile,
  includeUserData = false,
  plugins = null,
  dataPlugins = null,
  includeSecrets = false,
  homeDir = homedir(),
  onProgress,
} = {}) {
  return new Promise((resolvePack) => {
    if (typeof installDir !== 'string' || installDir === '') {
      resolvePack({ ok: false, code: -1, output: '缺少 installDir' })
      return
    }
    if (typeof outFile !== 'string' || outFile === '') {
      resolvePack({ ok: false, code: -1, output: '缺少 outFile' })
      return
    }

    const parent = dirname(installDir)
    const leaf = basename(installDir)
    const args = ['-a', '-c', '-f', outFile]

    // 排除项必须写在文件列表之前：bsdtar 按顺序解析，exclude 只影响它之后出现的路径。
    //
    // node_modules 一定要排除：pnpm 的依赖层里有断链（指向已清理的 .pnpm 目录），
    // bsdtar 遇到会 `Cannot stat` 然后整体失败，而且它本来就能在新机器上 `pnpm install` 重建。
    // dsh-runtimes / cache / logs / dsh-ops / market-cache 都是可重建的内容。
    let includedPlugins = []
    let includedData = []
    let secretsIncluded = false
    let stagingDir = null

    if (includeUserData) {
      args.push(
        '--exclude', '.dsh/dsh-runtimes',
        '--exclude', '.dsh/cache',
        '--exclude', '.dsh/logs',
        '--exclude', '.dsh/dsh-ops',
        '--exclude', '*/node_modules',
        '--exclude', '*/node_modules/*',
        '--exclude', '*/market-cache.json',
      )

      // ---- 插件声明（package.json 的 dependencies）：默认全带，给了名单才过滤 ----
      if (Array.isArray(plugins)) {
        const active = readMainHarnessPlugins(homeDir)
        if (active.profile) {
          const profileDir = join(homeDir, '.dsh', 'profiles', active.profile)
          const filtered = buildFilteredProfilePackage(profileDir, plugins)
          if (filtered !== null) {
            try {
              stagingDir = nodeFs.mkdtempSync(join(tmpdir(), 'dsh-pack-staging-'))
              const stagedProfile = join(stagingDir, '.dsh', 'profiles', active.profile)
              nodeFs.mkdirSync(stagedProfile, { recursive: true })
              nodeFs.writeFileSync(join(stagedProfile, 'package.json'), filtered, 'utf8')
              // 注意：这里**不能**用 --exclude 去掉原文件——exclude 是全局模式匹配，
              // 会把 staging 里这份同路径的文件一起排掉（实测过，包里一份都没有）。
              // 改为让两份都进包，解压时后者覆盖前者（tar -x 默认覆盖）。
              includedPlugins = plugins.slice()
            } catch {
              /* staging 建不出来就退化为全带，不阻塞打包 */
              stagingDir = null
            }
          }
        }
      }

      // ---- 插件数据（data/）：默认一个都不带，勾了才放行 ----
      const allDataPlugins = listDataPlugins(homeDir).map((item) => item.name)
      if (Array.isArray(dataPlugins)) {
        const keep = new Set(dataPlugins.filter((name) => typeof name === 'string' && name !== ''))
        for (const name of allDataPlugins) {
          if (!keep.has(name)) args.push('--exclude', '.dsh/data/' + name)
        }
        includedData = allDataPlugins.filter((name) => keep.has(name))
      } else {
        args.push('--exclude', '.dsh/data')
      }

      // ---- 明文凭据：默认不带 ----
      if (includeSecrets === true) {
        secretsIncluded = true
      } else {
        args.push('--exclude', '.dsh/.credentials.yaml')
      }
    }

    // 程序本体
    args.push('-C', parent, leaf)

    // 用户数据（可选）
    if (includeUserData) {
      args.push('-C', homeDir, '.dsh')
    }

    // 过滤后的 profile 声明（覆盖上面被 exclude 掉的原文件）
    if (stagingDir !== null) {
      // 路径必须用正斜杠：bsdtar 对 Windows 反斜杠的目录参数处理不一致，
      // 会静默跳过整条路径（包内就少了这份过滤后的 package.json）。
      args.push('-C', stagingDir, '.dsh/profiles')
    }

    // 元信息：解压后靠它说明"这是什么、怎么恢复"
    let metaDir = null
    try {
      metaDir = nodeFs.mkdtempSync(join(tmpdir(), 'dsh-backup-meta-'))
      const meta = {
        format: 'dsh-encapsulation.harness-backup/1',
        createdAt: new Date().toISOString(),
        includeUserData: includeUserData || false,
        // 审计用：这份包里到底带了哪些插件数据、有没有带明文凭据
        plugins: includedPlugins,
        includeSecrets: secretsIncluded,
        layout: { app: leaf + '/', userData: includeUserData ? '.dsh/' : null },
        restoreHint: includeUserData
          ? '解压后：① dsh-home 整个文件夹放到任意位置（例如 D:\\DeepSeek Harness\\），双击里面的 DeepSeek Harness.exe 即可运行，无需安装；② .dsh 整个文件夹移到用户主目录（Windows: C:\\Users\\<你的用户名>\\），若那里已有 .dsh 请先备份再替换；③ 插件依赖（node_modules）不在包内，首次运行前进 ~/.dsh/profiles/<profile> 执行 pnpm install 重建。'
          : '解压后得到一个 dsh-home 目录，放到任意位置、双击 DeepSeek Harness.exe 即可运行（无需安装）。要连插件与对话一起迁移，请在导出时勾选「包含用户数据」。',
      }
      nodeFs.writeFileSync(join(metaDir, 'backup.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8')
      args.push('-C', metaDir, 'backup.json')
    } catch {
      /* 元信息写不出来不阻塞打包，只是包里少一份说明 */
    }

    const cleanup = () => {
      for (const dir of [metaDir, stagingDir]) {
        if (dir === null) continue
        try {
          nodeFs.rmSync(dir, { recursive: true, force: true })
        } catch {
          /* 忽略 */
        }
      }
    }

    const child = spawn('tar', args, { cwd: parent, windowsHide: true })

    let output = ''
    const collect = (chunk) => {
      const text = chunk.toString('utf8')
      output = (output + text).slice(-4000)
      if (onProgress) onProgress(text)
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.on('error', (error) => {
      cleanup()
      resolvePack({ ok: false, code: -1, output: output + String(error) })
    })
    child.on('close', (code) => {
      cleanup()
      resolvePack({
        ok: code === 0,
        code: code ?? -1,
        output: output.slice(-2000),
        outFile,
        includeUserData: includeUserData || false,
        includedPlugins,
        secretsIncluded,
      })
    })
  })
}

export { dirSizeMb }

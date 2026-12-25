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
import { basename, dirname, join, resolve } from 'node:path'
import { listZipEntries } from './zip.js'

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

/**
 * 统计目录的条目数与总字节数。
 *
 * 条目数给 `tar -v` 口径用；字节数用来估算压缩后的预期大小
 * （zip/tar.gz 对 Electron 安装目录的压缩比稳定在 0.35 左右）。
 */
function countTree(dir) {
  let entries = 0
  let bytes = 0
  const stack = [dir]
  try {
    while (stack.length > 0) {
      const current = stack.pop()
      entries += 1
      for (const item of nodeFs.readdirSync(current, { withFileTypes: true })) {
        if (item.isDirectory()) {
          stack.push(join(current, item.name))
        } else {
          entries += 1
          try {
            bytes += nodeFs.statSync(join(current, item.name)).size
          } catch {
            /* 单个文件读不到就跳过 */
          }
        }
      }
    }
  } catch {
    return { entries, bytes }
  }
  return { entries, bytes }
}

/**
 * 统计源安装目录里 app.asar.unpacked 的条目数（文件 + 目录），作为门检基准。
 *
 * 为什么不用固定常量（比如 1000）：不同版本 unpacked 的内容会变。
 * 用源目录实际数量做基准，才能既挡住"漏光了"，也挡住"漏了一部分"。
 */
function countUnpackedEntries(installDir) {
  const root = join(installDir, 'resources', 'app.asar.unpacked')
  let count = 0
  const stack = [root]
  try {
    while (stack.length > 0) {
      const current = stack.pop()
      for (const entry of nodeFs.readdirSync(current, { withFileTypes: true })) {
        count += 1
        if (entry.isDirectory()) stack.push(join(current, entry.name))
      }
    }
  } catch {
    return 0
  }
  return count
}

/**
 * 打包后门检：程序目录的关键子树必须一个不少。
 *
 * 事故背景：曾经用「任意层级的 node_modules」通配排除，误伤了程序自带的 unpacked 依赖，
 * 包里只剩 resources/app.asar，漏掉同级的 app.asar.unpacked（259 MB / 1666 文件）
 * 与 runtime（271 MB），用户在新机器上双击直接崩（koffi ENOENT，宿主 startup 阶段致命退出）。
 *
 * 归档索引里标 `unpacked: true` 的条目必须与磁盘实体成对存在——索引在、实体不在就 ENOENT。
 *
 * @param expectUnpacked - 源目录的实际条目数；给了就要求包内至少到它的 90%。
 *   曾经写成 `unpackedInPack > 0 && unpackedInPack < 1000`，结果**一条不漏地全漏掉**时
 *   计数为 0，条件不成立直接放行——那是最坏的情形反而没拦住。
 */
export async function verifyPack(outFile, leaf, expectUnpacked = 0) {
  // 用 node 自己的 zip 中央目录解析（lib/zip.js），不再依赖外部 tar：
  // Windows 的 bsdtar 能列 zip，Linux 的 GNU tar 不能 —— 以前 Linux 上这里一律报「tar -tf 失败」。
  let entries
  try {
    entries = await listZipEntries(outFile)
  } catch (error) {
    return { ok: false, reason: '读取 zip 失败：' + (error instanceof Error ? error.message : String(error)) }
  }

  // 这三条是 Electron 应用的骨架，缺任何一个都起不来
  const required = ['resources/app.asar', 'resources/app.asar.unpacked/', 'resources/runtime/']
  const missing = required.filter((rel) => {
    const prefix = leaf + '/' + rel
    // 文件要求精确命中（否则 app.asar 会被 app.asar.unpacked/ 的前缀误匹配为「存在」）；
    // 目录要求存在该目录条目，或者至少有以它为前缀的条目
    if (rel.endsWith('/')) return !entries.some((entry) => entry === prefix || entry.startsWith(prefix))
    return !entries.includes(prefix)
  })

  // 再比 unpacked 的条目数：有基准就要求 ≥90%，没基准（老调用）退回数量级检查
  const unpackedInPack = entries.filter((entry) => entry.startsWith(leaf + '/resources/app.asar.unpacked/')).length
  let warning = null
  if (expectUnpacked > 0) {
    const floor = Math.floor(expectUnpacked * 0.9)
    if (unpackedInPack < floor) {
      warning = 'app.asar.unpacked 只有 ' + unpackedInPack + ' 个条目，源目录有 ' + expectUnpacked + ' 个（要求 ≥' + floor + '）'
    }
  } else if (unpackedInPack < 100) {
    // 没有基准时也不敢放行：完整安装是四位数，个位数说明基本漏光了
    warning = 'app.asar.unpacked 只有 ' + unpackedInPack + ' 个条目，明显偏少'
  }

  return {
    ok: missing.length === 0 && warning === null,
    missing,
    unpackedEntries: unpackedInPack,
    totalEntries: entries.length,
    reason: missing.length > 0 ? '包内缺少关键目录：' + missing.join(', ') : warning,
  }
}

/**
 * 找出目录里指向不存在目标的符号链接（断链）。
 *
 * 为什么要它：pnpm 在某些布局下会把依赖做成 symlink。如果目标是本地 link:
 * （比如 dshpcl-workbench -> D:\某个本地目录），打包机上那个目录被删了，
 * 链接就断——bsdtar 遇到会 `Cannot stat` 然后整体失败。
 * 断链的插件本来就没法用（实体都不在），所以按名字排除掉，让其余内容照常打包。
 */
export function findBrokenLinks(dir) {
  const broken = []
  try {
    for (const entry of nodeFs.readdirSync(dir)) {
      const full = join(dir, entry)
      let isLink = false
      try {
        isLink = nodeFs.lstatSync(full).isSymbolicLink()
      } catch {
        continue
      }
      if (isLink && !nodeFs.existsSync(full)) broken.push(entry)
    }
  } catch {
    /* 目录不存在或读不到，当作没有断链 */
  }
  return broken
}

/**
 * 递归列出目录下所有符号链接（含子目录里的），返回相对该目录的 POSIX 路径。
 *
 * 为什么要排除**全部**符号链接而不仅是断链：
 * pnpm 给 `link:`/`file:` 依赖建出来的符号链接指向原机路径（如 D:\dsh-top-work\...）。
 * 打包后在新机器解压时 bsdtar 会逐个报 `Can't create '\\?\C:\...\dsh-comfyui-plus'`
 * （普通用户没有 SeCreateSymbolicLinkPrivilege），解压退出码变 1；而且即使建成了，
 * 指向的也是原机路径，没有意义。这些插件由 linked-plugins/ + restore-links.ps1 负责重建。
 */
export function collectSymlinks(dir) {
  const out = []
  const walk = (cur, relBase) => {
    let entries
    try {
      entries = nodeFs.readdirSync(cur, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(cur, entry.name)
      const rel = relBase === '' ? entry.name : relBase + '/' + entry.name
      let isLink = false
      try {
        isLink = nodeFs.lstatSync(full).isSymbolicLink()
      } catch {
        continue
      }
      if (isLink) {
        out.push(rel)
        continue
      }
      if (entry.isDirectory()) walk(full, rel)
    }
  }
  walk(dir, '')
  return out
}

/**
 * 扫描目录，找出「打不开（不可读 / 断链）」的文件，返回归档内相对路径。
 *
 * 为什么需要：Windows bsdtar 碰到任何一条打不开的条目就会中止后续目录的遍历
 * （实测：两个被 Defender 拦住的 .sh 让整个 attachments / profiles/<profile>/node_modules
 * 目录都没进包）。提前把它们排除掉，tar 就不会中途翻车。
 *
 * 符号链接单列：有效链接不动（tar 原样存），断链排除（否则 tar 报 Cannot stat）。
 */
export function collectUnreadableFiles(root, archivePrefix, { skip = [] } = {}) {
  // 只对「可执行脚本类」做打开测试：实测逐文件打开 1.5 万个文件要 140 秒
  // （Defender 每个文件都要过一遍），而真正会被拦的几乎都是脚本。
  // 其它类型万一读不了，还有 packMainHarness 里的「解析报错 → 排除重试」兜底。
  const RISKY = /\.(sh|bash|zsh|ps1|psm1|bat|cmd|vbs|vbe|scr|hta)$/i
  const out = []
  const stack = [root]
  while (stack.length > 0) {
    const cur = stack.pop()
    let entries
    try {
      entries = nodeFs.readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = join(cur, entry.name)
      const rel = full.slice(root.length + 1).replace(/\\/g, '/')
      if (skip.some((p) => rel === p || rel.startsWith(p + '/'))) continue
      const archivePath = archivePrefix + '/' + rel
      if (entry.isSymbolicLink()) {
        try {
          nodeFs.statSync(full)
        } catch {
          out.push(archivePath)
        }
        continue
      }
      if (entry.isDirectory()) {
        stack.push(full)
        continue
      }
      if (!RISKY.test(entry.name)) continue
      let fd = -1
      try {
        fd = nodeFs.openSync(full, 'r')
      } catch {
        out.push(archivePath)
      } finally {
        if (fd >= 0) {
          try {
            nodeFs.closeSync(fd)
          } catch {
            /* ignore */
          }
        }
      }
    }
  }
  return out
}

/**
 * 随包附带的启动器脚本内容。
 *
 * 解决的是解压后的最后一步：`.dsh` 必须放到 `%USERPROFILE%\.dsh` 才能被 DSH 认，
 * 让用户手动拖拽既容易拖错位置，也容易覆盖掉自己原有的配置。
 *
 * 脚本行为：
 *   1. 校验同目录下确实有 .dsh 与 dsh-home
 *   2. 目标已存在 → 先把旧的改名备份（带时间戳），再放新的
 *   3. 部署完成 → 启动 DeepSeek Harness.exe
 *
 * 用 CRLF：cmd 对 LF 换行的解析会出错。
 * 中文靠 `chcp 65001` 显示，文件本身按 UTF-8 写出。
 */
export const LAUNCHER_SCRIPT = [
  "@echo off",
  "chcp 65001 >nul",
  "setlocal",
  "set \"PKG=%~dp0\"",
  "set \"SRC=%PKG%.dsh\"",
  "set \"DST=%USERPROFILE%\\.dsh\"",
  "set \"APP=%PKG%dsh-home\\DeepSeek Harness.exe\"",
  "",
  "if not exist \"%SRC%\" goto :no_src",
  "if not exist \"%APP%\" goto :no_app",
  "",
  "rem 本机已有用户 harness：弹窗问要不要覆盖",
  "if not exist \"%DST%\" goto :deploy",
  "",
  "for /f \"delims=\" %%i in ('powershell -NoProfile -STA -EncodedCommand QQBkAGQALQBUAHkAcABlACAALQBBAHMAcwBlAG0AYgBsAHkATgBhAG0AZQAgAFMAeQBzAHQAZQBtAC4AVwBpAG4AZABvAHcAcwAuAEYAbwByAG0AcwA7ACAAWwBTAHkAcwB0AGUAbQAuAFcAaQBuAGQAbwB3AHMALgBGAG8AcgBtAHMALgBNAGUAcwBzAGEAZwBlAEIAbwB4AF0AOgA6AFMAaABvAHcAKAAiAFNfTVI1dRGB8l0JZyAAaABhAHIAbgBlAHMAcwAM/y9mJlSGidZ2n1MgAGgAYQByAG4AZQBzAHMAH/8iACwAIgBEAGUAZQBwAFMAZQBlAGsAIABIAGEAcgBuAGUAcwBzACIALAA0ACwAMwAyACkALgBUAG8AUwB0AHIAaQBuAGcAKAApAA==') do set \"ANS=%%i\"",
  "if \"%ANS%\"==\"Yes\" goto :overwrite",
  "goto :refuse",
  "",
  ":overwrite",
  "for /f %%i in ('powershell -NoProfile -Command \"Get-Date -Format yyyyMMdd-HHmmss\"') do set \"TS=%%i\"",
  "rem 覆盖前先改名备份，不直接删用户的配置",
  "move \"%DST%\" \"%DST%.bak-%TS%\" >nul 2>nul",
  "if errorlevel 1 goto :backup_fail",
  "",
  ":deploy",
  "rem 用 robocopy 而不是 xcopy：实测 xcopy 复制 15000+ 文件会在中途报",
  "rem 'file creation error - The system cannot find the path specified' 并整体失败，",
  "rem robocopy 同一份目录一次过（Dirs 4854 / Files 15178 / FAILED 0）。",
  "rem robocopy 退出码 0-7 都算成功，>=8 才是真失败。",
  "robocopy \"%SRC%\" \"%DST%\" /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS >nul",
  "if errorlevel 8 goto :copy_fail",
  "",
  "rem 包里有 link/file 插件源码时，先把它们接回 profile 再启动",
  "if exist \"%PKG%restore-links.ps1\" if exist \"%DST%\\linked-plugins\\manifest.json\" (",
  "  echo.",
  "  echo [需要恢复本地插件] 即将运行 restore-links.ps1 ...",
  "  start /wait \"\" powershell -NoProfile -ExecutionPolicy Bypass -File \"%PKG%restore-links.ps1\"",
  ")",
  "",
  ":launch",
  "start \"\" \"%APP%\"",
  "rem 部署完成，启动器使命结束，自删（延迟 3 秒，等窗口退出）",
  "start \"\" cmd /c \"timeout /t 3 >nul & del /f /q \"%~f0\"\"",
  "exit /b 0",
  "",
  ":refuse",
  "powershell -NoProfile -STA -EncodedCommand QQBkAGQALQBUAHkAcABlACAALQBBAHMAcwBlAG0AYgBsAHkATgBhAG0AZQAgAFMAeQBzAHQAZQBtAC4AVwBpAG4AZABvAHcAcwAuAEYAbwByAG0AcwA7ACAAWwBTAHkAcwB0AGUAbQAuAFcAaQBuAGQAbwB3AHMALgBGAG8AcgBtAHMALgBNAGUAcwBzAGEAZwBlAEIAbwB4AF0AOgA6AFMAaABvAHcAKAAiAFNfTVI1dRGB8l0JZyh1N2IgAGgAYQByAG4AZQBzAHMAAjBgAG4AYABuAOWCgYk5ZSh1LGcFUwz/94tIUYpiIAAuAGQAcwBoACAA+3lwjQz/jVHNkbBl44mLU9CPTIgsZy9UqFJoVgIwIgAsACIARABlAGUAcABTAGUAZQBrACAASABhAHIAbgBlAHMAcwAiACwAMAAsADEANgApACAAfAAgAE8AdQB0AC0ATgB1AGwAbAA=",
  "exit /b 1",
  "",
  ":no_src",
  "powershell -NoProfile -STA -EncodedCommand QQBkAGQALQBUAHkAcABlACAALQBBAHMAcwBlAG0AYgBsAHkATgBhAG0AZQAgAFMAeQBzAHQAZQBtAC4AVwBpAG4AZABvAHcAcwAuAEYAbwByAG0AcwA7ACAAWwBTAHkAcwB0AGUAbQAuAFcAaQBuAGQAbwB3AHMALgBGAG8AcgBtAHMALgBNAGUAcwBzAGEAZwBlAEIAbwB4AF0AOgA6AFMAaABvAHcAKAAiAKFsCWd+YjBSIAAuAGQAcwBoACAA7nZVXwIwYABuAGAAbgD3i254pIssZy9UqFJoVoxUIABkAHMAaAAtAGgAbwBtAGUAATAuAGQAcwBoACAAKFcMVABOh2X2TjlZzJECMCIALAAiAEQAZQBlAHAAUwBlAGUAawAgAEgAYQByAG4AZQBzAHMAIgAsADAALAAxADYAKQAgAHwAIABPAHUAdAAtAE4AdQBsAGwA",
  "exit /b 1",
  "",
  ":no_app",
  "powershell -NoProfile -STA -EncodedCommand QQBkAGQALQBUAHkAcABlACAALQBBAHMAcwBlAG0AYgBsAHkATgBhAG0AZQAgAFMAeQBzAHQAZQBtAC4AVwBpAG4AZABvAHcAcwAuAEYAbwByAG0AcwA7ACAAWwBTAHkAcwB0AGUAbQAuAFcAaQBuAGQAbwB3AHMALgBGAG8AcgBtAHMALgBNAGUAcwBzAGEAZwBlAEIAbwB4AF0AOgA6AFMAaABvAHcAKAAiAKFsCWd+YjBSIABkAHMAaAAtAGgAbwBtAGUAXABEAGUAZQBwAFMAZQBlAGsAIABIAGEAcgBuAGUAcwBzAC4AZQB4AGUAAjBgAG4AYABuAPeLbniki4tTKX8FU4xbdGXjiYtTDP+hbAlnq4hAZ2+PIFKJY4dl9k4CMCIALAAiAEQAZQBlAHAAUwBlAGUAawAgAEgAYQByAG4AZQBzAHMAIgAsADAALAAxADYAKQAgAHwAIABPAHUAdAAtAE4AdQBsAGwA",
  "exit /b 1",
  "",
  ":backup_fail",
  "powershell -NoProfile -STA -EncodedCommand QQBkAGQALQBUAHkAcABlACAALQBBAHMAcwBlAG0AYgBsAHkATgBhAG0AZQAgAFMAeQBzAHQAZQBtAC4AVwBpAG4AZABvAHcAcwAuAEYAbwByAG0AcwA7ACAAWwBTAHkAcwB0AGUAbQAuAFcAaQBuAGQAbwB3AHMALgBGAG8AcgBtAHMALgBNAGUAcwBzAGEAZwBlAEIAbwB4AF0AOgA6AFMAaABvAHcAKAAiAAdZ/U6wcwlnIAAuAGQAcwBoACAAMVkljQz/g1vvU/2AY2uriGBTKHUCMGAAbgBgAG4A94tIUXNR7ZVjayhX0I9MiIR2IABEAGUAZQBwAFMAZQBlAGsAIABIAGEAcgBuAGUAcwBzACAAjVHViwIwIgAsACIARABlAGUAcABTAGUAZQBrACAASABhAHIAbgBlAHMAcwAiACwAMAAsADEANgApACAAfAAgAE8AdQB0AC0ATgB1AGwAbAA=",
  "exit /b 1",
  "",
  ":copy_fail",
  "powershell -NoProfile -STA -EncodedCommand QQBkAGQALQBUAHkAcABlACAALQBBAHMAcwBlAG0AYgBsAHkATgBhAG0AZQAgAFMAeQBzAHQAZQBtAC4AVwBpAG4AZABvAHcAcwAuAEYAbwByAG0AcwA7ACAAWwBTAHkAcwB0AGUAbQAuAFcAaQBuAGQAbwB3AHMALgBGAG8AcgBtAHMALgBNAGUAcwBzAGEAZwBlAEIAbwB4AF0AOgA6AFMAaABvAHcAKAAiAA1ZNlIgAC4AZABzAGgAIAAxWSWNAjBgAG4AYABuADhewYmfU+BWGv/BeNh2enr0lQ1Os40M/xZiQGfSa2+P9k7mYipiAjAiACwAIgBEAGUAZQBwAFMAZQBlAGsAIABIAGEAcgBuAGUAcwBzACIALAAwACwAMQA2ACkAIAB8ACAATwB1AHQALQBOAHUAbABsAA==",
  "exit /b 1",
].join('\r\n') + '\r\n'

/**
 * 找出 profile 里所有用 `link:` / `file:` 指向本机路径的插件。
 *
 * 为什么要专门处理：这类插件的**源码不在 `~/.dsh` 里**，而在用户自己的开发目录
 * （比如 `D:\dsh-top-work\plugins\xxx`）。它们只在 node_modules 下留一个符号链接，
 * 而符号链接在打包时会被跳过（断链还会让 bsdtar 整体失败）。
 *
 * 结果就是：包在新机上解压后，这些插件全都没有——正是实测遇到的情况
 * （10 个自研插件缺失，新机只能从 npm 重装 registry 插件）。
 *
 * @returns `{ id, spec, type, path, exists }[]`
 */
export function collectLinkedPlugins(profileDir) {
  let pkg
  try {
    pkg = JSON.parse(nodeFs.readFileSync(join(profileDir, 'package.json'), 'utf8'))
  } catch {
    return []
  }
  const deps = (pkg && pkg.dependencies) || {}
  const out = []
  for (const [id, rawSpec] of Object.entries(deps)) {
    const spec = String(rawSpec)
    const m = /^(link|file):(.+)$/.exec(spec)
    if (m === null) continue
    const target = resolve(m[2])
    out.push({
      id,
      spec,
      type: m[1],
      path: target,
      exists: nodeFs.existsSync(target),
    })
  }
  return out
}

/** 把插件 id（可能带 @scope/）转成一个安全的目录名。 */
function linkedDirName(id) {
  return String(id)
    .replace(/^@/, '')
    .replace(/[/\\:*?"<>|]+/g, '__')
    .slice(0, 80)
}

/**
 * 把 link/file 插件的源码复制进 staging，让它们跟着包一起走。
 *
 * 复制时排除 `node_modules` 与 `.git`：前者依赖能在新机重装，后者是版本历史，
 * 两者都可能是源码体积的数倍。
 *
 * @returns 实际带走的插件清单（写进 manifest）
 */
function stageLinkedPlugins(profileDir, stagingDir) {
  const plugins = collectLinkedPlugins(profileDir)
  const bundled = []
  for (const item of plugins) {
    if (!item.exists) continue // 链接目标已经不在了，带了也没用
    const dirName = linkedDirName(item.id)
    const dest = join(stagingDir, '.dsh', 'linked-plugins', dirName)
    try {
      nodeFs.cpSync(item.path, dest, {
        recursive: true,
        filter: (src) => {
          const base = basename(src)
          return base !== 'node_modules' && base !== '.git'
        },
      })
      bundled.push({
        id: item.id,
        type: item.type,
        originalSpec: item.spec,
        originalPath: item.path,
        bundled: dirName,
      })
    } catch {
      /* 单个插件复制失败就跳过，其余照带 */
    }
  }
  return bundled
}

/**
 * 部署后把 link:/file: 插件接回去的脚本内容。
 *
 * 策略是「优先恢复原路径」：pnpm 的 lock 里记的是绝对路径，能复原就完全不用改 lock。
 * 只有原路径确实建不出来（比如新机没有 D 盘）时，才把 spec 改指向 `.dsh/linked-plugins/`，
 * 那种情况需要重新 pnpm install 让 lock 更新。
 *
 * 文件按 UTF-8 **带 BOM** 写出——PowerShell 5 不带 BOM 会把中文读成乱码。
 */
export const RESTORE_LINKS_SCRIPT = [
  '# 把随包带入的 link:/file: 插件接回 profile',
  '# 用法：右键「使用 PowerShell 运行」，或在终端里 powershell -ExecutionPolicy Bypass -File restore-links.ps1',
  'param([switch]$Force)',
  '$ErrorActionPreference = "Stop"',
  '',
  '# 包根目录：脚本就放在包根，所以用 $PSScriptRoot（右键"使用 PowerShell 运行"时也有值）。',
  '$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }',
  '',
  '$dsh = Join-Path $env:USERPROFILE ".dsh"',
  '$linkedRoot = Join-Path $dsh "linked-plugins"',
  '$manifestPath = Join-Path $linkedRoot "manifest.json"',
  '',
  'if (-not (Test-Path $manifestPath)) {',
  '  Write-Host "没有找到 .dsh/linked-plugins/manifest.json，说明这个包里没有本地插件，无需处理。" -ForegroundColor Yellow',
  '  Read-Host "按回车退出"',
  '  exit 0',
  '}',
  '',
  '$manifest = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json',
  '$profile = $manifest.profile',
  '$profileDir = Join-Path $dsh "profiles\\$profile"',
  '$pkgFile = Join-Path $profileDir "package.json"',
  '',
  'if (-not (Test-Path $pkgFile)) {',
  '  Write-Host "找不到 profile：$pkgFile" -ForegroundColor Red',
  '  Read-Host "按回车退出"',
  '  exit 1',
  '}',
  '',
  'Write-Host "共 $($manifest.plugins.Count) 个本地插件待恢复，profile = $profile" -ForegroundColor Cyan',
  'Write-Host ""',
  '',
  '$pkg = Get-Content $pkgFile -Raw -Encoding UTF8 | ConvertFrom-Json',
  '$needInstall = $false',
  '$okCount = 0',
  '$redirectCount = 0',
  '',
  'foreach ($p in $manifest.plugins) {',
  '  $bundled = Join-Path $linkedRoot $p.bundled',
  '  if (-not (Test-Path $bundled)) {',
  '    Write-Host ("  [跳过] {0}：包里没有 {1}" -f $p.id, $p.bundled) -ForegroundColor DarkYellow',
  '    continue',
  '  }',
  '',
  '  $restored = $false',
  '  try {',
  '    $parent = Split-Path -Parent $p.originalPath',
  '    if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }',
  '    Copy-Item -Path $bundled -Destination $p.originalPath -Recurse -Force',
  '    Write-Host ("  [原路径] {0} -> {1}" -f $p.id, $p.originalPath) -ForegroundColor Green',
  '    $restored = $true',
  '    $okCount++',
  '  } catch {',
  '    Write-Host ("  [原路径不可用] {0}：{1}" -f $p.id, $_.Exception.Message) -ForegroundColor DarkYellow',
  '  }',
  '',
  '  if (-not $restored) {',
  '    # 必须写**绝对路径**。原来写的是相对路径 ../../linked-plugins/xxx，',
  '    # 结果 DSH 全量报 "cannot resolve profile bundle"：',
  '    # dsh-app-boot 的 resolveBundleDir 用 createRequire(anchor).resolve.paths(pkg)',
  '    # 拿到一批 node_modules 搜索路径，再 existsSync(join(searchPath, pkg, "package.json"))；',
  '    # pnpm 为相对 link: 建出来的符号链接，其基准目录和这些 searchPath 不是同一个层级，',
  '    # existsSync 直接返回 false。改成绝对路径后与「原路径恢复」的形态一致，立刻可解析。',
  '    $abs = (Join-Path $dsh "linked-plugins\\$($p.bundled)").Replace("\\", "/")',
  '    $newSpec = $p.type + ":" + $abs',
  '    $prop = $pkg.dependencies.PSObject.Properties[$p.id]',
  '    if ($prop) { $prop.Value = $newSpec } else { $pkg.dependencies | Add-Member -NotePropertyName $p.id -NotePropertyValue $newSpec -Force }',
  '    Write-Host ("           改指向 {0}" -f $abs) -ForegroundColor Yellow',
  '    $redirectCount++',
  '    $needInstall = $true',
  '  }',
  '}',
  '',
  'if ($redirectCount -gt 0) {',
  '  # 关键：不能写 BOM。PowerShell 5.1 的 Set-Content -Encoding UTF8 会写 EF BB BF，',
  '  # DSH 用纯 UTF-8 解析 package.json，开头多出 BOM 就直接崩在 dsh-desktop:boot',
  '  # （Unexpected token "?", "{" is not valid JSON）。必须用无 BOM 的 UTF8Encoding。',
  '  $json = $pkg | ConvertTo-Json -Depth 30',
  '  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)',
  '  [System.IO.File]::WriteAllText($pkgFile, $json, $utf8NoBom)',
  '  Write-Host ""',
  '  Write-Host "有 $redirectCount 个插件改了指向，需要重新安装依赖。" -ForegroundColor Yellow',
  '}',
  '',
  'if ($needInstall -or $Force) {',
  '  Write-Host ""',
  '  Write-Host "正在 pnpm install（可能需要几分钟）..." -ForegroundColor Cyan',
  '  # 新机上 pnpm 通常不在 PATH：DSH 自带 runtime，优先用包内那一份。',
  '  # 坑：runtime/bin 下的 node 是 #!/bin/sh 壳脚本（Linux 用），node.cmd 也只是',
  '  # 个包装器，它 exec 的是 $DSH_DESKTOP_NODE_EXECUTABLE——也就是 Electron 主程序。',
  '  # 所以必须自己把 DSH_DESKTOP_NODE_EXECUTABLE 指到 DeepSeek Harness.exe，',
  '  # 再调 node.cmd；直接用 node（无扩展名）在 Windows 上是空操作，pnpm 根本不会启动。',
  '  $electronExe = Join-Path $root "dsh-home\\DeepSeek Harness.exe"',
  '  $nodeCmd = Join-Path $root "dsh-home\\resources\\runtime\\bin\\node.cmd"',
  '  $pnpmCjs = Join-Path $root "dsh-home\\resources\\runtime\\primary-runtime\\dependencies\\pnpm\\bin\\pnpm.cjs"',
  '  Push-Location $profileDir',
  '  try {',
  '    if ((Test-Path $electronExe) -and (Test-Path $nodeCmd) -and (Test-Path $pnpmCjs)) {',
  '      Write-Host "  用包内 Electron 运行时：$electronExe" -ForegroundColor DarkGray',
  '      $prevNodeEnv = $env:DSH_DESKTOP_NODE_EXECUTABLE',
  '      $prevRunAsNode = $env:ELECTRON_RUN_AS_NODE',
  '      $prevCI = $env:CI',
  '      $env:DSH_DESKTOP_NODE_EXECUTABLE = $electronExe',
  '      $env:ELECTRON_RUN_AS_NODE = "1"',
  '      # CI=true 让 pnpm 不再要求交互确认；代价是它默认开 frozen-lockfile。',
  '      $env:CI = "true"',
  '      try {',
  '        # 包里带的 node_modules 是"半残"的（.pnpm 空、符号链接指向原机的 D:\\dsh-top-work），',
  '        # pnpm 一比对就发现要整目录重建，但重建需要 TTY 确认：',
  '        #   ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY  Aborted removal of modules directory due to no TTY',
  '        # 所以先自己把这个残缺目录删掉，绕开它的交互确认。',
  '        $nm = Join-Path $profileDir "node_modules"',
  '        $pnpmStorePre = Join-Path $nm ".pnpm"',
  '        $preCount = if (Test-Path $pnpmStorePre) { @(Get-ChildItem $pnpmStorePre -Force -ErrorAction SilentlyContinue).Count } else { 0 }',
  '        if ($preCount -lt 5) {',
  '          Write-Host "  清掉包里带的残缺 node_modules（.pnpm 只有 $preCount 项）" -ForegroundColor DarkGray',
  '          Remove-Item -Path $nm -Recurse -Force -ErrorAction SilentlyContinue',
  '        }',
  '        # --no-frozen-lockfile 是必须的：包里 lockfile 记的是原机的绝对路径',
  '        # （D:/dsh-top-work/plugins/xxx），而我们把 package.json 改成了相对路径，',
  '        # 两边对不上，frozen-lockfile 会直接报 ERR_PNPM_OUTDATED_LOCKFILE 并中止。',
  '        & $nodeCmd $pnpmCjs install --no-frozen-lockfile',
  '      } finally {',
  '        $env:DSH_DESKTOP_NODE_EXECUTABLE = $prevNodeEnv',
  '        $env:ELECTRON_RUN_AS_NODE = $prevRunAsNode',
  '        $env:CI = $prevCI',
  '      }',
  '    } else {',
  '      Write-Host "  包内 runtime 缺失，退回系统 pnpm" -ForegroundColor DarkYellow',
  '      pnpm install --no-frozen-lockfile',
  '    }',
  '  } catch {',
  '    Write-Host ("  pnpm install 失败：{0}" -f $_.Exception.Message) -ForegroundColor Red',
  '    Write-Host "  可以手动进 profile 目录跑一次 pnpm install，然后重开 DSH。" -ForegroundColor Yellow',
  '  } finally {',
  '    Pop-Location',
  '  }',
  '',
  '  # 硬校验：pnpm install 有时会"看起来成功但实际没装"（退出码 0、输出空白）。',
  '  # 判据看 node_modules 顶层条目数，不要看 .pnpm —— pnpm v11 把真实依赖放在全局',
  '  # content-addressable store，profile 的 .pnpm 里常常只有 lock.yaml 一项，',
  '  # 但顶层 node_modules 已经有几十个硬链接，那才是装好的证据。',
  '  $nmCheck = Join-Path $profileDir "node_modules"',
  '  $topCount = if (Test-Path $nmCheck) { @(Get-ChildItem $nmCheck -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne ".bin" -and $_.Name -ne ".pnpm" }).Count } else { 0 }',
  '  $storeCount = 0',
  '  $pnpmStore = Join-Path $nmCheck ".pnpm"',
  '  if (Test-Path $pnpmStore) { $storeCount = @(Get-ChildItem $pnpmStore -Force -ErrorAction SilentlyContinue).Count }',
  '  Write-Host ""',
  '  if ($topCount -lt 10) {',
  '    Write-Host ("  [失败] node_modules 顶层只有 {0} 项 —— 依赖没有装上。" -f $topCount) -ForegroundColor Red',
  '    Write-Host "  插件会全部显示「包不可用」。请手动在这个目录执行：" -ForegroundColor Yellow',
  '    Write-Host ("    cd `"{0}`"" -f $profileDir) -ForegroundColor DarkGray',
  '    Write-Host ("    `$env:DSH_DESKTOP_NODE_EXECUTABLE = `"{0}`"" -f $electronExe) -ForegroundColor DarkGray',
  '    Write-Host ("    & `"{0}`" `"{1}`" install --no-frozen-lockfile" -f $nodeCmd, $pnpmCjs) -ForegroundColor DarkGray',
  '    $installOk = $false',
  '  } else {',
  '    Write-Host ("  [成功] 依赖已装好（node_modules 顶层 {0} 项，.pnpm {1} 项）。" -f $topCount, $storeCount) -ForegroundColor Green',
  '    $installOk = $true',
  '  }',
  '}',
  '',
  'Write-Host ""',
  'Write-Host ("完成：原路径恢复 {0} 个，改指向 {1} 个。" -f $okCount, $redirectCount) -ForegroundColor Green',
  'Write-Host ""',
  'Write-Host "接下来请【完全退出并重新打开】DeepSeek Harness（不是刷新页面），服务端插件只在启动时加载。" -ForegroundColor Yellow',
  'Read-Host "按回车退出"',
].join('\r\n') + '\r\n'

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
    // 只给这三种能力（刷新 / 封包 / 版本更新），明确列出来，避免前端靠猜。
    capabilities: ['refresh', 'pack', 'update'],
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
  // detectMainHarness() 的结果。声明文件里要写产品名与版本，
  // 但这个函数本身不该再去探测一次（调用方已经有了）。
  info = null,
  onProgress,
} = {}) {
  return new Promise(async (resolvePack) => {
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

    // 加 -v：让 tar 把每个入包路径打到 stderr，用它数进度。
    // 不带 -v 时 tar 全程静默，一个几十秒的任务只能干等，没有任何反馈。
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
    /** 打包过程中发现不可读、必须跳过的归档内路径（tar 的 --exclude 用） */
    const skippedUnreadable = []

    if (includeUserData) {
      // 先扫一遍 .dsh：不可读 / 断链的文件先列出来。它们若留给 tar，tar 会在
      // 第一处报错后中止整个遍历，后面的目录全部进不了包（真实事故）。
      skippedUnreadable.push(
        ...collectUnreadableFiles(join(homeDir, '.dsh'), '.dsh', {
          // 与下面 --exclude 保持一致的几个大目录，不用扫
          skip: ['dsh-runtimes', 'cache', 'logs', 'dsh-ops', 'profiles/node_modules'],
        }),
      )
      args.push(
        '--exclude', '.dsh/dsh-runtimes',
        '--exclude', '.dsh/cache',
        '--exclude', '.dsh/logs',
        '--exclude', '.dsh/dsh-ops',
        '--exclude', '.dsh/data/*/market-cache.json',
        // 共享依赖层 `.dsh/profiles/node_modules` 整层排除：那是 pnpm 的符号链接集合，
        // 指向 .pnpm 实体目录；实测用户机上 .pnpm 已被清理，58 个链接全是断链，
        // 既打不进去（bsdtar Cannot stat）也没有实际内容。
        '--exclude', '.dsh/profiles/node_modules',
        // 各 profile 自己的 node_modules **必须保留**——那才是插件本体
        // （实测 desktop/node_modules 有 54 项、191 MB，所有插件都在里面）。
        // 之前连它一起排掉，用户解压后自然一个插件都没有。
        // 里面的符号链接由下面的动态排除处理。
      )

      // 动态排除各 profile node_modules 里的所有符号链接（不只是断链）。
      // 原因：pnpm 给 link:/file: 依赖建的符号链接指向原机的 D:\dsh-top-work\...；
      // 普通用户在新机解压时没有建符号链接的权限，bsdtar 会报一堆
      // `Can't create '\\?\C:\...\node_modules\dsh-comfyui-plus'` 并以退出码 1 结束。
      // 这些插件由 linked-plugins/ 源码 + restore-links.ps1 重新装回来。
      const profilesRoot = join(homeDir, '.dsh', 'profiles')
      try {
        for (const profileName of nodeFs.readdirSync(profilesRoot)) {
          const nmDir = join(profilesRoot, profileName, 'node_modules')
          if (!nodeFs.existsSync(nmDir)) continue
          for (const linkRel of collectSymlinks(nmDir)) {
            args.push('--exclude', '.dsh/profiles/' + profileName + '/node_modules/' + linkRel)
          }
        }
      } catch {
        /* 扫不动就跳过，真有问题打包时会报出来 */
      }

      // 未勾选的插件：**代码也一起排除**，不能只过滤 package.json 的声明。
      // 否则会出现"声明里没它、node_modules 里却有它"的矛盾状态，行为取决于宿主是读声明还是扫目录。
      // 只排 profile dependencies 里明确声明过的名字，不碰传递依赖（acorn、argparse 这些还要用）。
      if (Array.isArray(plugins)) {
        const active = readMainHarnessPlugins(homeDir)
        if (active.profile) {
          try {
            const pkgFile = join(profilesRoot, active.profile, 'package.json')
            const pkg = JSON.parse(nodeFs.readFileSync(pkgFile, 'utf8'))
            const keep = new Set(plugins)
            keep.add('dsh-encapsulation')
            for (const dep of Object.keys((pkg && pkg.dependencies) || {})) {
              if (keep.has(dep)) continue
              args.push('--exclude', '.dsh/profiles/' + active.profile + '/node_modules/' + dep)
            }
          } catch {
            /* 读不到声明就只按断链处理，不扩大排除 */
          }
        }
      }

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

      // 凭据类：默认一律不带。只排 `.credentials.yaml` 一个文件是不够的——
      // 实测用户环境里还有 .dsh/bizyair.key（第三方 sk- key）、
      // .dsh/dsh-console-token.json（控制面令牌）、.dsh/dsh-console-devices.json（设备登记）。
      // 用户按文档以为「不带凭据」却把 API 余额和控制权一起发了出去，这点必须堵住。
      if (includeSecrets === true) {
        secretsIncluded = true
      } else {
        args.push(
          '--exclude', '.dsh/.credentials.yaml',
          '--exclude', '.dsh/*.key',
          '--exclude', '.dsh/*.pem',
          '--exclude', '.dsh/*.token',
          '--exclude', '.dsh/*credentials*',
          '--exclude', '.dsh/*secret*',
          '--exclude', '.dsh/dsh-console-*.json',
        )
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

    // 启动器脚本：解压后双击它就能完成「部署 .dsh + 启动」，不用手动拖文件夹
    let launcherPath = null
    let linkedBundled = []
    if (includeUserData) {
      try {
        const launcherDir = stagingDir !== null ? stagingDir : nodeFs.mkdtempSync(join(tmpdir(), 'dsh-pack-launcher-'))
        if (stagingDir === null) stagingDir = launcherDir
        const launcherFile = join(launcherDir, 'Start-DSH.cmd')
        nodeFs.writeFileSync(launcherFile, LAUNCHER_SCRIPT, 'utf8')
        launcherPath = launcherFile
        args.push('-C', launcherDir, 'Start-DSH.cmd')

        // 来源标记写进 .dsh 内部：部署后会跟着复制到 %USERPROFILE%\.dsh，
        // 下次另一个包的启动器就能看出「现有配置是从某个备份来的」而不是用户手工建的。
        const originDir = join(launcherDir, '.dsh')
        nodeFs.mkdirSync(originDir, { recursive: true })
        const origin = {
          format: 'dsh-encapsulation.backup-origin/1',
          kind: 'deployed-from-backup',
          packedAt: new Date().toISOString(),
          product: info ? info.product : null,
          version: info ? info.version : null,
          note: '这个 .dsh 是从 dsh-encapsulation 的主 Harness 备份包部署的，不是用户手工创建的',
        }
        nodeFs.writeFileSync(join(originDir, '.backup-origin.json'), JSON.stringify(origin, null, 2) + '\n', 'utf8')
        args.push('-C', launcherDir, '.dsh/.backup-origin.json')

        // 包根目录的醒目说明：防止有人把解压出来的 .dsh 直接当成自己的用户目录去改
        const readmeName = 'README-BACKUP.txt'
        nodeFs.writeFileSync(
          join(launcherDir, readmeName),
          [
            '这个压缩包是 DeepSeek Harness 的「备份包」，不是安装程序，也不是用户配置目录。',
            '',
            '包里有两样东西：',
            '  ' + leaf + '/     整个 DSH 程序（Electron 应用，可放任意位置）',
            '  .dsh/            某台机器上的用户数据（插件、对话、凭据）',
            '',
            '正确用法：双击同目录下的 Start-DSH.cmd，它会：',
            '  1. 检查本机是否已有用户 harness（%USERPROFILE%\\.dsh）',
            '  2. 已有 → 弹窗询问是否覆盖（覆盖前会改名备份为 .dsh.bak-时间戳）',
            '  3. 没有 → 直接部署',
            '  4. 部署完成后启动程序，并自删启动器',
            '',
            '不要直接把 .dsh 整个目录当成"我的配置"去编辑——它只是别人机器上的快照。',
            '.dsh/.backup-origin.json 记录了这份数据的来源，可以看到它是从备份部署的。',
          ].join('\r\n') + '\r\n',
          'utf8',
        )
        args.push('-C', launcherDir, readmeName)

        // 恢复 link 插件的脚本。UTF-8 带 BOM，否则 PowerShell 5 会把中文读成乱码。
        const restoreName = 'restore-links.ps1'
        nodeFs.writeFileSync(join(launcherDir, restoreName), '\ufeff' + RESTORE_LINKS_SCRIPT, 'utf8')
        args.push('-C', launcherDir, restoreName)

        // link:/file: 插件的源码不在 ~/.dsh 里，必须单独收集，否则新机上这些插件全缺
        const activeProfile = readMainHarnessPlugins(homeDir).profile
        if (activeProfile) {
          const profileDir = join(homeDir, '.dsh', 'profiles', activeProfile)
          const bundled = stageLinkedPlugins(profileDir, launcherDir)
          if (bundled.length > 0) {
            // manifest 告诉部署后该怎么改 package.json 的 spec
            const manifest = {
              format: 'dsh-encapsulation.linked-plugins/1',
              createdAt: new Date().toISOString(),
              profile: activeProfile,
              note: '这些是本机用 link:/file: 指向外部目录的插件，源码已随包带入。部署后运行 restore-links.ps1 把它们接回去。',
              plugins: bundled,
            }
            nodeFs.writeFileSync(
              join(launcherDir, '.dsh', 'linked-plugins', 'manifest.json'),
              JSON.stringify(manifest, null, 2) + '\n',
              'utf8',
            )
            skippedUnreadable.push(
              ...collectUnreadableFiles(
                join(launcherDir, '.dsh', 'linked-plugins'),
                '.dsh/linked-plugins',
              ),
            )
            args.push('-C', launcherDir, '.dsh/linked-plugins')
            linkedBundled = bundled
          }
        }
      } catch {
        /* 写不出启动器/说明不影响打包，只是用户得手动部署 .dsh */
      }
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
        // 提示里引用 layout.app 的实际值，不写死 "dsh-home"——
        // 安装目录可能叫 "DeepSeek Harness"，写死会让用户按提示找不到那个文件夹。
        restoreHint: includeUserData
          ? '解压后：① ' + leaf + ' 整个文件夹放到任意位置（例如 D:\\DeepSeek Harness\\），双击里面的 DeepSeek Harness.exe 即可运行，无需安装；② .dsh 整个文件夹移到用户主目录（Windows: C:\\Users\\<你的用户名>\\），若那里已有 .dsh 请先备份再替换；③ 插件代码已随包带入（.dsh/profiles/<profile>/node_modules），解压后插件直接可用，不需要再跑 pnpm install。例外：用本地 link（link:/file:）安装的插件，其源码不在 .dsh 里，需要单独拷贝。'
          : '解压后得到一个 ' + leaf + ' 目录，放到任意位置、双击 DeepSeek Harness.exe 即可运行（无需安装）。要连插件与对话一起迁移，请在导出时勾选「包含用户数据」。',
        // 供 .dsh 内部的来源标记复用（见下方 .backup-origin.json）
        origin: {
          packedBy: 'dsh-encapsulation',
          packedAt: new Date().toISOString(),
          product: info.product,
          version: info.version,
          archiveHint: '用户harness-' + info.version + '-<时间戳>.zip',
        },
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

    // 进度：**不用 tar -v 的行数**。实测它的 stderr 是块缓冲的——
    // 前 8 秒只吐 13 行、最后 1 秒吐出 8775 行，进度条会一直停在 0% 然后瞬间跳 99%。
    //
    // 改成盯输出文件的增长：实测每秒稳定写 10-20 MB，是连续可靠的信号。
    // 百分比按「已写入 / 预估最终大小」算，预估用源目录字节数 × 0.35
    // （Electron 安装目录的 zip 压缩比实测稳定在这个量级）。
    let srcBytes = 0
    try {
      srcBytes = countTree(installDir).bytes
      if (includeUserData) srcBytes += countTree(join(homeDir, '.dsh')).bytes
    } catch {
      srcBytes = 0
    }
    const expectedBytes = srcBytes > 0 ? Math.round(srcBytes * 0.35) : 0
    let lastPercent = -1
    const ticker = setInterval(() => {
      if (!onProgress) return
      let written = 0
      try {
        written = nodeFs.statSync(outFile).size
      } catch {
        return /* 还没创建出来 */
      }
      // 估算只用于展示，封顶 99%，真正的 100% 在门检通过后给
      const percent = expectedBytes > 0 ? Math.min(99, Math.floor((written / expectedBytes) * 100)) : 0
      if (percent === lastPercent) return
      lastPercent = percent
      onProgress({ phase: 'packing', writtenBytes: written, expectedBytes, percent })
    }, 500)
    ticker.unref?.()

    // 执行一次 tar，收集 stdout/stderr。
    const runTar = (extraExcludes) =>
      new Promise((resolveRun) => {
        const runArgs = args.slice()
        // 排除项必须写在文件列表之前；插在 -f outFile 之后、已有 excludes 之前即可。
        if (extraExcludes.length > 0) {
          runArgs.splice(4, 0, ...extraExcludes.flatMap((p) => ['--exclude', p]))
        }
        let buf = ''
        const child = spawn('tar', runArgs, { cwd: parent, windowsHide: true })
        child.stdout?.on('data', (chunk) => {
          buf = (buf + chunk.toString('utf8')).slice(-12000)
        })
        child.stderr?.on('data', (chunk) => {
          buf = (buf + chunk.toString('utf8')).slice(-12000)
        })
        child.on('error', (error) => resolveRun({ code: -1, output: buf + String(error) }))
        child.on('close', (code) => resolveRun({ code: code ?? -1, output: buf }))
      })

    // 从 tar 的错误输出里解析打不开的条目路径。
    // 实测格式（Windows bsdtar 3.8.8）：
    //   tar.exe: Couldn't open .dsh/redteam/setup.sh: Invalid argument
    //   tar.exe: .dsh/profiles/node_modules/accepts: Cannot stat: No such file or directory
    const parseUnreadable = (text) => {
      const bad = []
      for (const line of text.split(/\r?\n/)) {
        let m = /Couldn't open (.+?): /.exec(line)
        if (!m) m = /^tar(?:\.exe)?:\s+(.+?): Cannot stat: /.exec(line)
        if (!m) m = /^tar(?:\.exe)?:\s+(.+?): Can't open: /.exec(line)
        if (m) bad.push(m[1].replace(/\\/g, '/'))
      }
      return bad
    }

    // Windows 的 bsdtar 一旦遇到打不开的条目（Defender 拦截、权限不足、断链），
    // 会**中止后续目录的遍历**，而且只报一条错——结果包没了半截（实测只有 483 MB，
    // attachments、profiles/*/node_modules、data 等整批目录都不在包里）。
    // 这里把报出来的路径逐个加进 --exclude 重跑，直到没有新的坏条目。
    // 这些文件本来就读不了，跳过它们是唯一能得到完整包的办法。
    let runResult = null
    for (let attempt = 0; attempt <= 12; attempt++) {
      try {
        nodeFs.rmSync(outFile, { force: true })
      } catch {
        /* ignore */
      }
      runResult = await runTar(skippedUnreadable)
      if (runResult.code === 0) break
      const newly = parseUnreadable(runResult.output).filter((p) => !skippedUnreadable.includes(p))
      if (newly.length === 0) break
      skippedUnreadable.push(...new Set(newly))
    }

    clearInterval(ticker)
    cleanup()
    if (runResult.code !== 0) {
      // 失败的 zip 不能留在磁盘上——用户会以为"包已经好了"，拿一个缺文件的包去迁移。
      try {
        nodeFs.rmSync(outFile, { force: true })
      } catch {
        /* ignore */
      }
      resolvePack({
        ok: false,
        code: runResult.code ?? -1,
        output: runResult.output.slice(-2000),
        outFile,
        includeUserData: includeUserData || false,
        includedPlugins,
        secretsIncluded,
        skippedUnreadable,
      })
      return
    }

    // 门检：程序骨架必须完整。不通过就当打包失败，绝不交付一个"启动即崩"的包。
    // 用源目录的实际条目数做基准——固定常量挡不住"全漏"（计数为 0 时反而放行）。
    const check = await verifyPack(outFile, leaf, countUnpackedEntries(installDir))
    // 门检不过同样不能留包
    if (!check.ok) {
      try {
        nodeFs.rmSync(outFile, { force: true })
      } catch {
        /* ignore */
      }
    }
    resolvePack({
      ok: check.ok,
      code: runResult.code,
      output: check.ok ? runResult.output.slice(-2000) : check.reason || '门检未通过',
      outFile,
      includeUserData: includeUserData || false,
      includedPlugins,
      secretsIncluded,
      skippedUnreadable,
      verify: check,
    })
  })
}

export { dirSizeMb }

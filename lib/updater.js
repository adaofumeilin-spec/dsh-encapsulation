/**
 * 主 Harness 的版本检测与更新。
 *
 * 数据源：正在运行的 Electron 安装目录里的 `resources/app-update.yml`（electron-updater 的
 * latest-*.yml 约定）：provider/url/channel → `<url><channel>.yml`。该 yml 里有最新版本号、
 * 安装包地址、大小与 sha512。拿不到配置时退回官方内置地址。
 *
 * 分三层，每一层都可单独测试：
 *   - 解析：parseAppUpdateYml / parseVersionFeed / compareVersions
 *   - 网络：checkForUpdate / downloadUpdate（fetch 可注入）
 *   - 本机：readFeedConfig / verifyFileSha512 / launchInstaller（spawn 可注入）
 *
 * 边界：这里只负责「检测 + 下载 + 校验 + 启动官方安装程序」。
 * 真正覆盖程序文件的是官方安装向导自己；用户数据在 ~/.dsh，不在安装目录里。
 *
 * @module dsh-encapsulation/updater
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** 拿不到 app-update.yml 时的官方兜底 feed（2026-12-16 实测返回 0.3.0-rc.2）。 */
export const DEFAULT_FEED_URL = 'https://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml'

/** 更新包落点：~/.dsh/data/dsh-encapsulation/updates（与插件其它数据在一起）。 */
export function defaultUpdatesDir(home = homedir()) {
  return join(home, '.dsh', 'data', 'dsh-encapsulation', 'updates')
}

// ------------------------------------------------------------------ 标量 / Yaml 小工具

function unquoteScalar(raw) {
  let value = String(raw).trim()
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      value = value.slice(1, -1)
    }
  }
  return value.trim()
}

/**
 * 从第 i 行开始收集一个标量。
 *   - 普通标量：就在同一行
 *   - 块标量（`>-` / `>` / `|-` / `|`）：收集后续缩进更深的行，按折叠或字面量规则拼起来
 *
 * @param lines - 整份文本按行拆开（已去掉 \r）。
 * @param i - 键所在行号（0 基）。
 * @param keyIndent - 键的缩进（空格数）。块内容必须比它更深。
 * @param inline - 冒号后面的内容。
 * @returns `{ value, next }`，next 是下一个未消费的行号。
 */
function collectScalar(lines, i, keyIndent, inline) {
  const head = String(inline === undefined || inline === null ? '' : inline).trim()
  const blockMatch = /^([>|])([+-]?)$/.exec(head)
  if (blockMatch === null) {
    return { value: unquoteScalar(head), next: i + 1 }
  }

  const folded = blockMatch[1] === '>'
  const chompStrip = blockMatch[2] === '-'
  const blockLines = []
  let contentIndent = null
  let j = i + 1
  for (; j < lines.length; j += 1) {
    const line = lines[j]
    if (line.trim() === '') {
      blockLines.push('')
      continue
    }
    const indent = line.match(/^ */)[0].length
    if (indent <= keyIndent) break
    if (contentIndent === null) contentIndent = indent
    blockLines.push(line.slice(Math.min(indent, contentIndent)))
  }
  // 尾随空行属于分隔符，不属于标量内容
  while (blockLines.length > 0 && blockLines[blockLines.length - 1].trim() === '') blockLines.pop()
  // 去掉开头的空行
  while (blockLines.length > 0 && blockLines[0].trim() === '') blockLines.shift()

  let value
  if (folded) {
    value = ''
    let previousBlank = true
    for (const line of blockLines) {
      if (line.trim() === '') {
        value += '\n'
        previousBlank = true
      } else {
        value += (previousBlank ? '' : ' ') + line.trim()
        previousBlank = false
      }
    }
  } else {
    value = blockLines.join('\n')
  }
  if (!chompStrip && value !== '') value += '\n'
  return { value: value.trim(), next: j }
}

/**
 * 解析 electron-builder 生成的 `app-update.yml`（顶层简单键值）。
 * 只需要 url / channel / provider 三个字段。
 */
export function parseAppUpdateYml(text) {
  const lines = String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n').split('\n')
  const result = {}
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.trim() === '' || line.trim().startsWith('#')) {
      i += 1
      continue
    }
    const match = /^([A-Za-z0-9_.-]+):[ \t]*(.*)$/.exec(line)
    if (match === null) {
      i += 1
      continue
    }
    const collected = collectScalar(lines, i, 0, match[2])
    result[match[1]] = collected.value
    i = collected.next
  }
  return result
}

/**
 * 解析 electron-updater 的版本 feed（如 nightly.yml）。
 *
 * 结构（实测）：
 *   version: 0.3.0-rc.2
 *   files:
 *     - url: >-
 *         https://download.deepseek.com/.../deepseek-harness-0.3.0-rc.2-win-x64.exe
 *       size: 312603688
 *       sha512: >-
 *         NZ65...
 *   path: >- ...
 *   sha512: >- ...
 *   releaseDate: '2026-12-14T07:47:37.226Z'
 *
 * @returns `{ version, downloadUrl, size, sha512, releaseDate, channel }`
 */
export function parseVersionFeed(text) {
  const lines = String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n').split('\n')
  const root = {}
  const files = []
  let currentFile = null
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) {
      i += 1
      continue
    }

    // `files:` 下面的列表项：`  - url: ...`
    const listMatch = /^(\s*)-\s+([A-Za-z0-9_.-]+):[ \t]*(.*)$/.exec(line)
    if (listMatch !== null) {
      const itemKeyIndent = listMatch[1].length + 2
      currentFile = {}
      files.push(currentFile)
      const collected = collectScalar(lines, i, itemKeyIndent, listMatch[3])
      currentFile[listMatch[2]] = collected.value
      i = collected.next
      continue
    }

    // 列表项的后续键：缩进比 `- ` 多（例如 `    size: 123`）
    const fileKeyMatch = /^(\s+)([A-Za-z0-9_.-]+):[ \t]*(.*)$/.exec(line)
    if (currentFile !== null && fileKeyMatch !== null && files.length > 0) {
      const collected = collectScalar(lines, i, fileKeyMatch[1].length, fileKeyMatch[3])
      currentFile[fileKeyMatch[2]] = collected.value
      i = collected.next
      continue
    }

    // 顶层键（也可能出现在根级，例如 version / path / sha512 / releaseDate）
    const rootMatch = /^([A-Za-z0-9_.-]+):[ \t]*(.*)$/.exec(line)
    if (rootMatch !== null) {
      currentFile = null
      if (rootMatch[1] === 'files' && rootMatch[2].trim() === '') {
        // 列表由后续的 `- url:` 行填充
        i += 1
        continue
      }
      const collected = collectScalar(lines, i, 0, rootMatch[2])
      root[rootMatch[1]] = collected.value
      i = collected.next
      continue
    }

    i += 1
  }

  const first = files.length > 0 ? files[0] : {}
  const version = String(root.version || '').trim()
  const downloadUrl = String(first.url || root.path || '').trim()
  const size = Number(first.size || 0) || 0
  const sha512 = String(first.sha512 || root.sha512 || '').trim()
  const releaseDate = String(root.releaseDate || '').trim()

  return { version, downloadUrl, size, sha512, releaseDate, files }
}

// ------------------------------------------------------------------ 版本比较

function parseSemver(raw) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(raw || '').trim())
  if (match === null) return null
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : [],
  }
}

/** 语义化版本比较：a<b 返回 -1，相等 0，a>b 返回 1。无法解析时抛错。 */
export function compareVersions(a, b) {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (left === null || right === null) {
    throw new Error('版本号不可比较：' + String(a) + ' / ' + String(b))
  }
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) return left.core[i] < right.core[i] ? -1 : 1
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0
  if (left.pre.length === 0) return 1
  if (right.pre.length === 0) return -1
  const length = Math.max(left.pre.length, right.pre.length)
  for (let i = 0; i < length; i += 1) {
    const x = left.pre[i]
    const y = right.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) {
      const dx = Number(x)
      const dy = Number(y)
      if (dx !== dy) return dx < dy ? -1 : 1
    } else if (xNumeric !== yNumeric) {
      return xNumeric ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

// ------------------------------------------------------------------ 本机：feed 配置

/**
 * 读 `<installDir>/resources/app-update.yml`，拼出 feed 地址。
 * 读不到或没有 url 时返回 `{ ok:false }`，由调用方决定是否走兜底地址。
 */
export function readFeedConfig(installDir) {
  try {
    const file = join(String(installDir || ''), 'resources', 'app-update.yml')
    if (!existsSync(file)) return { ok: false }
    const config = parseAppUpdateYml(readFileSync(file, 'utf8'))
    const url = String(config.url || '').trim()
    if (url === '') return { ok: false }
    const base = url.endsWith('/') ? url : url + '/'
    const channel = String(config.channel || 'latest').trim() || 'latest'
    return {
      ok: true,
      provider: String(config.provider || 'generic'),
      url: base,
      channel,
      feedUrl: base + channel + '.yml',
      updaterCacheDirName: String(config.updaterCacheDirName || ''),
    }
  } catch {
    return { ok: false }
  }
}

/** 解析实际要用的 feed 地址：环境变量覆盖 → app-update.yml → 官方兜底。 */
export function resolveFeedUrl(installDir, env = process.env) {
  const override = env && typeof env['DSH_ENCAPSULATION_UPDATE_FEED'] === 'string' ? env['DSH_ENCAPSULATION_UPDATE_FEED'].trim() : ''
  if (override !== '') return override
  const config = readFeedConfig(installDir)
  if (config.ok) return config.feedUrl
  return DEFAULT_FEED_URL
}

// ------------------------------------------------------------------ 网络：检查 / 下载

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

async function fetchText(url, fetchImpl, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'cache-control': 'no-cache' },
    })
    if (!response || !response.ok) {
      throw new Error('HTTP ' + String(response ? response.status : 'no response'))
    }
    return await response.text()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 检查当前版本是否落后于 feed 里的最新版本。
 * 失败返回 `{ ok:false, error }`，不抛异常（路由直接把它交给界面）。
 *
 * @param options.currentVersion - 当前安装版本（detectMainHarness().version）。
 * @param options.feedUrl - 版本 feed 地址。
 * @param options.fetchImpl - 可注入的 fetch（测试用）。
 * @param options.timeoutMs - 拉 feed 的超时（毫秒）。
 */
export async function checkForUpdate({
  currentVersion,
  feedUrl,
  fetchImpl = fetch,
  timeoutMs = 15000,
} = {}) {
  const current = String(currentVersion || '').trim()
  if (current === '' || current === 'unknown') {
    return { ok: false, error: '读不到当前主 Harness 的版本号', feedUrl: String(feedUrl || '') }
  }
  if (typeof feedUrl !== 'string' || feedUrl.trim() === '') {
    return { ok: false, error: '没有更新源地址', feedUrl: '' }
  }
  let text
  try {
    text = await fetchText(feedUrl, fetchImpl, timeoutMs)
  } catch (error) {
    return { ok: false, error: '检查更新失败：' + messageOf(error), feedUrl }
  }
  let feed
  try {
    feed = parseVersionFeed(text)
  } catch (error) {
    return { ok: false, error: '更新源内容无法解析：' + messageOf(error), feedUrl }
  }
  if (feed.version === '') {
    return { ok: false, error: '更新源没有给出可识别的版本号', feedUrl }
  }
  let order
  try {
    order = compareVersions(current, feed.version)
  } catch (error) {
    return { ok: false, error: messageOf(error), feedUrl }
  }
  const updateAvailable = order < 0
  return {
    ok: true,
    currentVersion: current,
    latestVersion: feed.version,
    updateAvailable,
    upToDate: !updateAvailable,
    downloadUrl: feed.downloadUrl,
    size: feed.size,
    sha512: feed.sha512,
    releaseDate: feed.releaseDate,
    feedUrl,
    checkedAt: new Date().toISOString(),
  }
}

/** 根据下载地址给更新包起一个安全的文件名（只留 basename，挡掉路径穿越）。 */
export function updateFileName(downloadUrl, version = '') {
  let raw = ''
  try {
    raw = basename(new URL(String(downloadUrl)).pathname)
  } catch {
    raw = basename(String(downloadUrl || '').split(/[?#]/)[0])
  }
  let name = String(raw || '')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '')
    .replace(/^-+/, '')
  if (!/\.exe$/i.test(name)) {
    const suffix = String(version || 'update').replace(/[^A-Za-z0-9._-]/g, '-')
    name = 'deepseek-harness-' + suffix + '-win-x64.exe'
  }
  return name
}

/** 流式计算文件的 sha512（base64），与 electron-updater feed 的 sha512 字段同一格式。 */
export function verifyFileSha512(filePath, expectedBase64) {
  return new Promise((resolveVerify) => {
    const expected = String(expectedBase64 || '').trim()
    if (expected === '') {
      resolveVerify(false)
      return
    }
    const hash = createHash('sha512')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', () => resolveVerify(false))
    stream.on('end', () => {
      try {
        resolveVerify(hash.digest('base64') === expected)
      } catch {
        resolveVerify(false)
      }
    })
  })
}

/**
 * 下载更新包：先写 `.part`，大小与 sha512 校验通过后才改名为最终文件。
 * 校验不过 / 下载中断时删除 `.part`，绝不留一个"看起来下载好了"的半成品。
 *
 * @param options.onProgress - 收到 `{ bytes, total }`（total 取响应 Content-Length 或 expectedSize）。
 * @returns `{ ok:true, file, bytes, sha512 }` 或 `{ ok:false, error, bytes }`
 */
export async function downloadUpdate({
  url,
  destFile,
  expectedSha512 = '',
  expectedSize = 0,
  fetchImpl = fetch,
  onProgress = null,
  timeoutMs = 30000,
} = {}) {
  const target = String(destFile || '')
  if (target === '') return { ok: false, error: '缺少下载目标路径' }
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    return { ok: false, error: '更新地址不可用：' + String(url) }
  }

  mkdirSync(dirname(target), { recursive: true })
  const part = target + '.part'
  try {
    rmSync(part, { force: true })
  } catch {
    /* 上一轮残留删不掉就让写入阶段报错 */
  }

  const controller = new AbortController()
  const headerTimer = setTimeout(() => controller.abort(), timeoutMs)
  let response
  try {
    response = await fetchImpl(url, { signal: controller.signal })
  } catch (error) {
    clearTimeout(headerTimer)
    return { ok: false, error: '下载更新失败：' + messageOf(error), bytes: 0 }
  }
  clearTimeout(headerTimer)
  if (!response || !response.ok) {
    return { ok: false, error: '下载更新失败：HTTP ' + String(response ? response.status : 'no response'), bytes: 0 }
  }

  const contentLength = Number((response.headers && typeof response.headers.get === 'function' && response.headers.get('content-length')) || 0) || 0
  const total = expectedSize > 0 ? expectedSize : contentLength
  let bytes = 0
  const hash = createHash('sha512')

  try {
    if (!response.body) throw new Error('响应没有内容')
    const meter = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length
        hash.update(chunk)
        if (typeof onProgress === 'function') {
          try {
            onProgress({ bytes, total })
          } catch {
            /* 进度回调异常不影响下载 */
          }
        }
        callback(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(part))
  } catch (error) {
    try {
      rmSync(part, { force: true })
    } catch {
      /* 忽略清理失败 */
    }
    return { ok: false, error: '下载更新失败：' + messageOf(error), bytes }
  }

  const digest = hash.digest('base64')
  if (expectedSize > 0 && bytes !== expectedSize) {
    try {
      rmSync(part, { force: true })
    } catch {
      /* 忽略清理失败 */
    }
    return { ok: false, error: '更新包大小不符（预期 ' + expectedSize + '，实际 ' + bytes + '）', bytes }
  }
  if (expectedSha512 !== '' && digest !== String(expectedSha512).trim()) {
    try {
      rmSync(part, { force: true })
    } catch {
      /* 忽略清理失败 */
    }
    return { ok: false, error: '更新包校验失败（sha512 不匹配），已删除下载的文件', bytes }
  }
  renameSync(part, target)
  return { ok: true, file: target, bytes, sha512: digest }
}

// ------------------------------------------------------------------ 本机：启动安装程序

/** 安装向导参数：默认交互式向导；silent=true 时走 NSIS 的 /S（自动化测试用）。 */
export function installerArgs({ silent = false } = {}) {
  return silent ? ['/S'] : []
}

/**
 * 启动官方安装向导。
 *
 * 用 `cmd /c start "" "<installer>"`：和用户在资源管理器里双击走同一条 shell 启动路径，
 * 安装向导的窗口才能出现在用户的桌面上。不要用 `Start-Process` 等价物（之前实测
 * Electron 系程序会被静默杀掉）；`detached + unref` 保证本进程不会被安装程序拖住。
 */
export function launchInstaller(installerPath, { silent = false, spawnImpl = spawn, platform = process.platform } = {}) {
  if (platform !== 'win32') {
    return { ok: false, error: '主 Harness 版本更新只支持 Windows 安装版' }
  }
  const file = String(installerPath || '')
  if (file === '' || !existsSync(file)) {
    return { ok: false, error: '找不到更新程序：' + file }
  }
  const args = installerArgs({ silent })
  try {
    const child = spawnImpl('cmd.exe', ['/c', 'start', '', file, ...args], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    if (typeof child.on === 'function') child.on('error', () => {})
    if (typeof child.unref === 'function') child.unref()
    return { ok: true, pid: typeof child.pid === 'number' ? child.pid : null, args }
  } catch (error) {
    return { ok: false, error: '启动安装程序失败：' + messageOf(error) }
  }
}

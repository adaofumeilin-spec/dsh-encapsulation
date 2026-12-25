/**
 * dsh-encapsulation / routes —— Host 侧的浏览器 HTTP 通道。
 *
 * 一条约定：**Client 只发 JSON，Host 只答 JSON**。
 * 所有路径都在 `/dsh-encapsulation/` 下（旧 `/dshpcl/` 前缀保留为别名），所有 id 先过 `normalizeSaveId`，所有落盘位置都在
 * `<savesDir>` 内（跨出这个根一律拒绝）。
 */
import { spawn } from 'node:child_process'
import { archiveExtension, createArchive, extractArchive, openCommand, packageManagerCommand, tarCommand } from './platform.js'
import { extractZip } from './zip.js'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { cp, mkdir, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  SAVE_FILE_EXTENSION,
  envPlanOf,
  filterMarket,
  installPlugin,
  isolationOf,
  localizedOf,
  normalizeSaveId,
  parseSaveFile,
  removePlugin,
  specOf,
  summarizePlugins,
  summarizeSave,
  togglePlugin,
} from './core.js'
import { MAIN_HARNESS_ID, detectMainHarness, listDataPlugins, mainHarnessDetail, mainHarnessRow, packMainHarness } from './mainHarness.js'
import {
  checkForUpdate,
  defaultUpdatesDir,
  downloadUpdate,
  launchInstaller,
  resolveFeedUrl,
  updateFileName,
  verifyFileSha512,
} from './updater.js'
import { disableAllPlugins, restorePlugins } from './pluginGuard.js'

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

function sendJson(response, status, body) {
  const payload = JSON.stringify(body)
  response.writeHead(status, JSON_HEADERS)
  response.end(payload)
}

function readBody(request, limit = 1_000_000) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体太大（上限 ' + Math.round(limit / 1024 / 1024) + ' MB）'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolveBody({})
        return
      }
      try {
        resolveBody(JSON.parse(text))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    request.on('error', reject)
  })
}

function sameOrigin(request) {
  const origin = request.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  const host = request.headers.host
  if (typeof host !== 'string') return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function insideOf(root, target) {
  const base = resolve(root)
  const full = resolve(target)
  return full === base || full.startsWith(base + (process.platform === 'win32' ? '\\' : '/')) ? full : null
}

/**
 * 解析导出目录：用户填了就用用户的，没填就用默认（savesDir/exports）。
 *
 * 这里刻意放开"写出 savesDir 之外"——那是用户明确要求的落点。
 * 代价是必须挡掉最危险的目标：要求绝对路径，并拒绝系统目录，
 * 免得一次手滑把几百 MB 的包写进 System32 或 Program Files。
 *
 * @returns `{ dir, custom:true }` 或 `{ dir, custom:false }` 或 `{ error }`
 */
/**
 * 轻量 zip 完整性预检：只读文件尾部 64 KB 找 EOCD（中央目录结束记录）。
 *
 * 为什么需要：包里 zip 走 bsdtar 解压（流式、省内存），但 bsdtar 遇到截断文件
 * 只会抛一句 `ZIP decompression failed (-5): Unknown error`，用户完全看不懂。
 * 而 zip 的中央目录在**文件末尾**，末尾没有 EOCD 就等于没传完——
 * 这种情况实测过：微信传大文件被截断，554 MB 的包尾部全是压缩数据，EOCD 出现 0 次。
 *
 * 只读尾部，不读全文件（几百 MB 全读进内存不划算）。
 *
 * @returns `{ ok: true }` 或 `{ ok: false, sizeBytes }`
 */
export async function checkZipComplete(filePath) {
  const SIG_EOCD = 0x06054b50
  let handle = null
  try {
    const info = await stat(filePath)
    // EOCD 固定 22 字节，后面最多跟 65535 字节注释
    const tailLen = Math.min(65557, info.size)
    if (tailLen < 22) return { ok: false, sizeBytes: info.size }

    const buf = Buffer.alloc(tailLen)
    handle = await open(filePath, 'r')
    await handle.read(buf, 0, tailLen, info.size - tailLen)

    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (buf.readUInt32LE(i) === SIG_EOCD) return { ok: true }
    }
    return { ok: false, sizeBytes: info.size }
  } catch {
    // 读不了就当没问题，交给后面的解压步骤报错
    return { ok: true }
  } finally {
    if (handle !== null) {
      try {
        await handle.close()
      } catch {
        /* 忽略 */
      }
    }
  }
}

/**
 * 确保目录存在。
 *
 * 为什么不能直接 `mkdir(dir, {recursive:true})`：Windows 上对**已存在的盘根**（`E:\`）
 * 调用会抛 `EPERM: operation not permitted`——`recursive` 本该"存在就跳过"，
 * 但盘根是设备路径，走的是不同分支。所以先判断存在性，再兜一次异常。
 */
export async function ensureDir(dir) {
  if (existsSync(dir)) return
  try {
    await mkdir(dir, { recursive: true })
  } catch (error) {
    // 创建失败但目录确实在（盘根、竞态创建）就放行，其余照抛
    if (existsSync(dir)) return
    throw error
  }
}

/**
 * 常见目录的中文/英文别名 → 用户主目录下的真实文件夹名。
 *
 * 用户很自然会写「桌面」「下载」而不是 `C:\Users\xxx\Desktop`。
 * 中文 Windows 的资源管理器显示名是中文，但磁盘上的真实目录名是英文，
 * 所以这里做一层映射，直接把别名落到 %USERPROFILE% 下的对应目录。
 */
const DIR_ALIASES = {
  桌面: 'Desktop',
  desktop: 'Desktop',
  文档: 'Documents',
  documents: 'Documents',
  下载: 'Downloads',
  downloads: 'Downloads',
  图片: 'Pictures',
  pictures: 'Pictures',
  视频: 'Videos',
  videos: 'Videos',
  音乐: 'Music',
  music: 'Music',
}

export function resolveExportDir(raw, fallback) {
  if (typeof raw !== 'string' || raw.trim() === '') return { dir: fallback, custom: false }
  let input = raw.trim()

  // 别名先展开，后面照常走绝对路径校验
  const alias = DIR_ALIASES[input.toLowerCase()]
  if (alias !== undefined) input = join(homedir(), alias)

  const isWindows = process.platform === 'win32'
  if (!isAbsolute(input)) {
    const example = isWindows ? 'D:\\DSH备份' : '/home/you/DSH备份'
    return {
      error:
        '请填绝对路径，例如 ' + example + '，或者直接写「桌面」「下载」「文档」这类名字。' +
        '（现在收到的是：' + raw.trim() + '）',
    }
  }
  const dir = resolve(input)
  // 注意：不要用 `resolve(dir,'..') === dir` 判断合法性——
  // 磁盘根目录（E:\ 或 /）的上级还是它自己，那样写会把根目录误判成非法目标。

  // 两种平台的系统目录分开列：Windows 路径与 POSIX 路径各自只在自己的平台上才可能命中。
  // 统一转成小写 + 正斜杠比较，避免大小写/分隔符差异漏判。
  const lower = dir.toLowerCase().replace(/\\/g, '/')
  const blocked = isWindows
    ? ['c:/windows', 'c:/program files', 'c:/program files (x86)', 'c:/programdata']
    : ['/bin', '/sbin', '/etc', '/usr', '/boot', '/dev', '/proc', '/sys', '/lib', '/lib64', '/run', '/var', '/root']
  for (const bad of blocked) {
    if (lower === bad || lower.startsWith(bad + '/')) {
      return { error: '不能导出到系统目录：' + dir }
    }
  }
  return { dir, custom: true }
}

function tokenizeQuery(url) {
  const query = url.searchParams
  return { get: (key) => query.get(key) ?? '' }
}

/**
 * 把两种真实存在的市场索引形状归一成同一行：
 *   - dsh-plugin-catalog / 项目内 registry.json（plugins[] + versions[] + source）
 *   - awesome-dsh-plugin.com/plugins.json（plugins[] + npm/url/install/category/description{en,zh}）
 * 归一后只保留前端画得出、装得动的字段。
 */
function normalizeRegistry(raw) {
  let rows = null
  if (Array.isArray(raw)) rows = raw
  else if (typeof raw === 'object' && raw !== null) {
    for (const key of ['plugins', 'items', 'entries', 'catalog', 'bundles']) {
      if (Array.isArray(raw[key])) {
        rows = raw[key]
        break
      }
    }
  }
  if (rows === null) throw new Error('这份索引不像插件索引：顶层没有 plugins / items / bundles 数组。')
  const plugins = []
  const seen = new Set()
  let skipped = 0
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) {
      skipped += 1
      continue
    }
    const name = String(row.name || row.npm || '').trim()
    if (name === '' || seen.has(name)) {
      skipped += 1
      continue
    }
    seen.add(name)
    const category = typeof row.category === 'string' ? row.category : Array.isArray(row.category) ? row.category[0] : ''
    const tags = []
    for (const source of [row.tags, row.keywords, row.capabilities]) {
      if (!Array.isArray(source)) continue
      for (const tag of source) {
        if (typeof tag === 'string' && tag.trim() !== '' && tags.indexOf(tag.trim()) === -1) tags.push(tag.trim())
      }
    }
    if (category !== '' && tags.indexOf(category) === -1) tags.unshift(category)
    const version = String(row.version || row.latest || (typeof row.latest === 'string' ? row.latest : '') || 'latest').trim()
    const spec = specFromRow(row, name, version)
    if (spec === '') {
      skipped += 1
      continue
    }
    plugins.push({
      name,
      title: String(row.title || row.npm || name),
      description: localizedOf(row.description),
      author: localizedOf(row.author) || String(row.owner || ''),
      tags: tags.slice(0, 8),
      latest: { version },
      spec,
      repositoryUrl: String(row.url || row.repositoryUrl || (row.repository && row.repository.url) || ''),
    })
  }
  return { plugins, skipped }
}

function specFromRow(row, name, version) {
  // 索引里有现成的 install 命令时以它为准：它带着作者写好的子路径与精确来源。
  const install = typeof row.install === 'string' ? row.install : ''
  const match = /\badd\s+(.+)$/i.exec(install)
  if (match !== null && match[1].trim() !== '') return match[1].trim()
  if (typeof row.npm === 'string' && row.npm.trim() !== '') {
    return version === 'latest' ? row.npm.trim() : row.npm.trim() + '@' + version
  }
  const url = String(row.url || row.repositoryUrl || '')
  const repo = /github\.com[/:]([^/#]+\/[^/#?]+?)(?:\.git)?(?:[#/]|$)/i.exec(url)
  if (repo !== null) {
    const directory = row.directory || (row.repository && row.repository.directory) || ''
    const bare = repo[1].replace(/\.git$/, '')
    return directory === '' ? 'github:' + bare : 'github:' + bare + '#' + directory
  }
  return ''
}

const SELF_PACKAGE = 'dsh-encapsulation'

export function createRoutes(context) {
  const { store, runtime, log, marketIndexUrl, fetchTimeoutMs, fallbackSavesDir, getPluginManager, profileName } = context
  const savesDir = store.savesDir
  /** @type {Array<{ source: string, fetchedAt: string, plugins: any[] }>} */
  let marketCache = { source: 'cache', fetchedAt: '', plugins: [] }
  const disposers = []

  // 主 Harness 版本更新：依赖都允许 context 注入，集成测试不必真的联网 / 真的跑安装程序。
  const packMainHarnessImpl = typeof context.packMainHarness === 'function' ? context.packMainHarness : packMainHarness
  const detectMain = typeof context.detectMainHarness === 'function' ? context.detectMainHarness : detectMainHarness
  const updateFetch = typeof context.updateFetch === 'function' ? context.updateFetch : fetch
  const updateLaunch = typeof context.launchInstaller === 'function' ? context.launchInstaller : launchInstaller
  const updateVerify = typeof context.verifyFileSha512 === 'function' ? context.verifyFileSha512 : verifyFileSha512
  // 更新前关闭所有第三方插件（防崩）。集成测试可以注入 spy，避免改到真实 profile。
  const guardPlugins = typeof context.disablePlugins === 'function' ? context.disablePlugins : disableAllPlugins
  const restoreGuardedPlugins = typeof context.restorePlugins === 'function' ? context.restorePlugins : restorePlugins
  const guardBackupFile = typeof context.guardBackupFile === 'string' && context.guardBackupFile !== '' ? context.guardBackupFile : ''
  const updatesDir =
    typeof context.updatesDir === 'string' && context.updatesDir !== ''
      ? context.updatesDir
      : process.env['DSH_ENCAPSULATION_UPDATE_DIR'] || defaultUpdatesDir()
  // 版本检查结果的内存缓存：同一安装版本 + 同一 feed 在 TTL 内不重复联网。
  const UPDATE_CHECK_TTL_MS = 10 * 60 * 1000
  let updateCheckCache = null
  // 同一时间只允许一个更新任务：下载 300+ MB 时重复点击不应该并发下载两次。
  let updateRunning = false
  // 打包任务（约 1 GB）也需要单飞：同一时间只允许一个，且和更新互斥。
  let mainPackRunning = false

  async function getUpdateInfo(info, { feedUrl, force = false } = {}) {
    const url = feedUrl || resolveFeedUrl(info.installDir)
    const key = String(info.version) + '|' + url
    const now = Date.now()
    if (!force && updateCheckCache !== null && updateCheckCache.key === key && now - updateCheckCache.at < UPDATE_CHECK_TTL_MS) {
      return { ...updateCheckCache.data, cached: true }
    }
    const result = await checkForUpdate({
      currentVersion: info.version,
      feedUrl: url,
      fetchImpl: updateFetch,
      timeoutMs: Math.min(Number(fetchTimeoutMs) || 15000, 20000),
    })
    if (result.ok) {
      const data = { ...result }
      updateCheckCache = { key, at: now, data }
      return data
    }
    return result
  }

  function route(path, handler) {
    const dispose = registerOne(path, handler)
    // 旧前缀 /dshpcl/* 保留为别名：页面热更新前后都还能调用。
    if (path.startsWith('/dsh-encapsulation/')) {
      registerOne('/dshpcl/' + path.slice('/dsh-encapsulation/'.length), handler)
    }
    return dispose
  }

  function registerOne(path, handler) {
    const dispose = context.webServer.register({
      path,
      handler: async (request, response) => {
        try {
          if (!sameOrigin(request)) {
            sendJson(response, 403, { ok: false, error: '不是同源请求' })
            return
          }
          await handler(request, response)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          log('warn', path + ' → ' + message)
          if (!response.headersSent) sendJson(response, 500, { ok: false, error: message })
          else response.end()
        }
      },
    })
    if (typeof dispose === 'function') disposers.push(dispose)
    return dispose
  }

  async function loadSave(saveId) {
    // 主 Harness 是虚拟条目，不落盘、不属于 savesDir。
    // 所有写操作（启动/停止/改名/删除/装运行时/装插件）都会经过这里，在这拦一道最省事。
    if (String(saveId) === MAIN_HARNESS_ID) {
      throw new Error('主 Harness 不是存档：只能刷新和封包，不支持该操作')
    }
    const id = normalizeSaveId(saveId)
    if (id === null) throw new Error('存档 id 不合法：' + String(saveId))
    const found = await store.readSave(id)
    return found
  }

  async function saveRow(found) {
    const plugins = await store.readPlugins(found.save.id)
    const summary = summarizeSave(found.save)
    return {
      ...summary,
      file: found.file,
      note: found.save.note,
      createdAt: found.save.createdAt,
      harnessInfo: found.save.harness,
      pluginsSummary: summarizePlugins(plugins.plugins),
      runtime: runtime.infoOf(found.save.id),
    }
  }

  // ---------------------------------------------------------------- 状态
  route('/dsh-encapsulation/status', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    let count = 0
    try {
      const listed = await store.listSaves()
      count = listed.saves.length
    } catch {
      count = 0
    }
    sendJson(response, 200, {
      ok: true,
      plugin: 'dsh-encapsulation',
      savesDir: existsSync(savesDir) ? savesDir : fallbackSavesDir,
      savesDirExists: existsSync(savesDir),
      saves: count,
      running: runtime.list(),
      marketIndexUrl,
      fetchTimeoutMs,
      platform: process.platform,
      node: process.version,
    })
  })

  // ---------------------------------------------------------------- 存档列表
  route('/dsh-encapsulation/saves', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    const listed = await store.listSaves()
    const rows = []
    // 主 Harness 排最前：它就是在跑的这个，通常也是用户最想先看一眼的。
    // 它不是存档（没有 *.dsave.json），只带 refresh / pack 两个能力。
    const main = detectMain()
    if (main.ok) rows.push(mainHarnessRow(main))
    for (const item of listed.saves) rows.push(await saveRow(item))
    sendJson(response, 200, { ok: true, dir: listed.dir, saves: rows, errors: listed.errors })
  })

  // ---------------------------------------------------------------- 单份存档
  route('/dsh-encapsulation/save', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    const query = tokenizeQuery(new URL(request.url, 'http://127.0.0.1'))
    const id = query.get('id')

    // 主 Harness 走单独分支：它不是存档，没有存档文件、没有插件清单、没有自己的日志。
    if (id === MAIN_HARNESS_ID) {
      const main = detectMain()
      if (!main.ok) return sendJson(response, 400, { ok: false, error: main.reason })
      const detail = mainHarnessDetail(main)
      return sendJson(response, 200, {
        ok: true,
        save: detail,
        // 主 Harness 的插件来自 profile，不是 savesDir；形状与 store.readPlugins() 对齐
        plugins: detail.plugins,
        logTail: '',
      })
    }

    const found = await loadSave(id)
    const plugins = await store.readPlugins(found.save.id)
    const row = await saveRow(found)
    sendJson(response, 200, {
      ok: true,
      save: {
        ...row,
        isolation: found.save.isolation,
        checks: isolationOf(found.save),
        env: envPlanOf(found.save),
        agents: found.save.agents,
        providers: found.save.providers,
      },
      plugins: plugins.plugins,
      logTail: runtime.logTail(found.save.id, 120),
    })
  })

  // ---------------------------------------------------------------- 新建存档
  route('/dsh-encapsulation/save/create', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (name === '') return sendJson(response, 400, { ok: false, error: '存档名不能为空' })
    const baseId = normalizeSaveId(
      (typeof body.id === 'string' && body.id.trim() !== '' ? body.id : name)
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, ''),
    )
    const listed = await store.listSaves()
    const taken = new Set(listed.saves.map((item) => item.save.id))
    let id = baseId
    if (id === null) {
      let index = 1
      while (taken.has('save-' + index)) index += 1
      id = 'save-' + index
    }
    if (taken.has(id)) {
      let index = 2
      while (taken.has(id + '-' + index)) index += 1
      id = id + '-' + index
    }
    const save = {
      version: 1,
      id,
      name,
      note: typeof body.note === 'string' ? body.note : '由存档管理面板创建',
      createdAt: new Date().toISOString(),
      agents: [],
      isolation: {
        workspace: id + '/workspace',
        runtimeRoot: id + '/runtime',
        port: 'auto',
        shareDaemon: false,
      },
      harness: null,
      providers: [],
    }
    const file = insideOf(savesDir, join(savesDir, id + SAVE_FILE_EXTENSION))
    if (file === null) return sendJson(response, 400, { ok: false, error: '存档路径越界' })
    await mkdir(savesDir, { recursive: true })
    await writeFile(file, JSON.stringify(save, null, 2) + '\n', 'utf8')
    await mkdir(insideOf(savesDir, join(savesDir, id, 'workspace')), { recursive: true })
    sendJson(response, 200, { ok: true, id, file })
  })

  // ---------------------------------------------------------------- 改名
  route('/dsh-encapsulation/save/rename', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (name === '') return sendJson(response, 400, { ok: false, error: '存档名不能为空' })
    const found = await loadSave(body.id)
    const raw = JSON.parse(await readFile(found.file, 'utf8'))
    raw.name = name
    const parsed = parseSaveFile(raw)
    if (!parsed.ok) return sendJson(response, 400, { ok: false, error: parsed.error })
    await writeFile(found.file, JSON.stringify(parsed.save, null, 2) + '\n', 'utf8')
    sendJson(response, 200, { ok: true, name })
  })

  // ---------------------------------------------------------------- 删除
  route('/dsh-encapsulation/save/delete', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const found = await loadSave(body.id)
    await runtime.stop(found.save.id).catch(() => undefined)
    const dir = insideOf(savesDir, join(savesDir, found.save.id))
    if (dir !== null && existsSync(dir)) await rm(dir, { recursive: true, force: true })
    await rm(found.file, { force: true })
    sendJson(response, 200, { ok: true })
  })

  // ---------------------------------------------------------------- 插件清单
  route('/dsh-encapsulation/plugins', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    const query = tokenizeQuery(new URL(request.url, 'http://127.0.0.1'))
    const found = await loadSave(query.get('id'))
    const plugins = await store.readPlugins(found.save.id)
    sendJson(response, 200, { ok: true, saveId: found.save.id, plugins: plugins.plugins, summary: summarizePlugins(plugins.plugins) })
  })

  route('/dsh-encapsulation/plugins/toggle', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const found = await loadSave(body.id)
    const current = await store.readPlugins(found.save.id)
    const next = togglePlugin(current.plugins, String(body.pluginId || ''), body.enabled === true)
    await store.writePlugins(found.save.id, next)
    sendJson(response, 200, { ok: true, plugins: next, summary: summarizePlugins(next) })
  })

  route('/dsh-encapsulation/plugins/remove', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const found = await loadSave(body.id)
    const current = await store.readPlugins(found.save.id)
    const next = removePlugin(current.plugins, String(body.pluginId || ''))
    await store.writePlugins(found.save.id, next)
    sendJson(response, 200, { ok: true, plugins: next, summary: summarizePlugins(next) })
  })

  route('/dsh-encapsulation/plugins/install', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const found = await loadSave(body.id)
    const current = await store.readPlugins(found.save.id)
    const candidate = {
      id: String(body.pluginId || body.id2 || body.spec || ''),
      version: String(body.version || '0.0.0'),
      displayName: String(body.displayName || body.name || body.spec || ''),
      kind: 'cordis-plugin',
      spec: String(body.spec || ''),
      source: String(body.source || 'market'),
    }
    const next = installPlugin(current.plugins, candidate, new Date().toISOString())
    await store.writePlugins(found.save.id, next)
    sendJson(response, 200, { ok: true, plugins: next, summary: summarizePlugins(next) })
  })

  // ---------------------------------------------------------------- 市场
  route('/dsh-encapsulation/market', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    const url = new URL(request.url, 'http://127.0.0.1')
    const query = tokenizeQuery(url)
    const refresh = query.get('refresh') === '1'

    if (refresh || marketCache.plugins.length === 0) {
      const cached = await store.readMarketCache()
      if (cached !== null && marketCache.plugins.length === 0) {
        marketCache = { source: 'cache', fetchedAt: cached.fetchedAt, plugins: cached.plugins }
      }
      if (refresh || marketCache.plugins.length === 0) {
        try {
          const raw = await store.fetchJson(marketIndexUrl)
          const plugins = normalizeRegistry(raw).plugins
          marketCache = {
            source: 'live',
            fetchedAt: new Date().toISOString(),
            plugins,
          }
          await store.writeMarketCache(marketIndexUrl, plugins, marketCache.fetchedAt)
        } catch (error) {
          log('warn', 'market 拉取失败，回退缓存：' + (error instanceof Error ? error.message : String(error)))
          if (marketCache.plugins.length === 0) {
            return sendJson(response, 502, {
              ok: false,
              error: '市场索引拉不到，也没有缓存：' + (error instanceof Error ? error.message : String(error)),
            })
          }
          marketCache.source = 'cache'
        }
      }
    }

    const matched = filterMarket(marketCache.plugins, { query: query.get('query') })
    const rows = matched.slice(0, 300).map((plugin) => ({
      name: plugin.name,
      title: plugin.title,
      description: plugin.description,
      author: plugin.author,
      tags: plugin.tags.slice(0, 6),
      latest: plugin.latest.version,
      spec: plugin.spec || specOf(plugin),
      repositoryUrl: plugin.repositoryUrl,
    }))
    sendJson(response, 200, {
      ok: true,
      source: marketCache.source,
      fetchedAt: marketCache.fetchedAt,
      total: matched.length,
      plugins: rows,
    })
  })

  // ------------------------------------------------- 主 Harness 整包（Windows）
  //
  // 注意：这两个接口碰的是 savesDir **之外**的东西（正在运行的 DSH 安装目录），
  // 和「存档封包」是两回事——存档封包导的是 node 运行时（可跨平台还原），
  // 这里导的是 Electron 应用本体（~1 GB，仅 Windows 可用）。
  route('/dsh-encapsulation/main-harness', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    const info = detectMain()
    sendJson(response, 200, {
      ok: true,
      supported: info.ok,
      reason: info.ok ? undefined : info.reason,
      installDir: info.ok ? info.installDir : undefined,
      product: info.ok ? info.product : undefined,
      version: info.ok ? info.version : undefined,
      caution: '导出的是整套 DSH 安装（Electron 应用，约 1 GB），解压后只能在 Windows 上运行；要跨平台迁移请用存档封包。',
    })
  })

  /**
   * 主 Harness 打包任务（后台执行）：整包约 1 GB，30~60 秒。
   * 和版本更新一样，不能挂在同步请求上——长请求可能被浏览器 / 系统代理 / 中间层掐断，
   * 前端只剩 “Failed to fetch”，而后端还在打包。POST 立即返回 started，
   * 进度与结果写进 progressState.main（kind:'main-pack'），前端轮询 /progress。
   */
  async function runMainPackTask({ info, outFile, includeUserData, plugins, dataPlugins, includeSecrets, startedAt }) {
    try {
      const result = await packMainHarnessImpl({
        installDir: info.installDir,
        outFile,
        includeUserData,
        plugins,
        dataPlugins,
        includeSecrets,
        // 声明文件里要写产品名/版本，直接复用探测结果，不必在 packMainHarness 里再探一次
        info,
        // 把 tar 的写入进度同步到共享状态，供前端轮询
        onProgress: (p) => {
          progressState.main = {
            phase: p.phase,
            kind: 'main-pack',
            percent: p.percent,
            writtenBytes: p.writtenBytes,
            expectedBytes: p.expectedBytes,
            startedAt,
          }
        },
      })
      if (!result.ok) {
        // 把 tar 的关键错误行直接给用户：原来的固定文案（"可能被占用或磁盘不足"）
        // 让真实原因（比如某个文件被 Defender 拦住）完全看不到。
        const detail = String(result.output || '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== '' && !/^tar(?:\.exe)?:\s*Error exit delayed/i.test(line))
          .slice(0, 2)
          .join('；')
        const errorText =
          detail !== ''
            ? '打包失败：' + detail.slice(0, 300)
            : '打包失败（安装目录可能被其他程序占用，或磁盘空间不足）'
        const prevPercent =
          progressState.main && typeof progressState.main.percent === 'number' ? progressState.main.percent : 0
        progressState.main = {
          phase: 'error',
          kind: 'main-pack',
          percent: prevPercent,
          error: errorText,
          startedAt,
          result: { ok: false, error: errorText, output: result.output },
        }
        return
      }
      progressState.main = {
        phase: 'done',
        kind: 'main-pack',
        percent: 100,
        file: outFile,
        startedAt,
        result: {
          ok: true,
          file: outFile,
          version: info.version,
          product: info.product,
          includeUserData,
          // 让界面能如实告诉用户"这个包里到底有什么"
          plugins: result.includedPlugins || [],
          includeSecrets: result.secretsIncluded === true,
          // 打不开的文件（通常被 Defender/杀软拦住）：如实回报，不静默藏起来
          skippedUnreadable: result.skippedUnreadable || [],
          note: includeUserData
            ? '包含插件配置与会话；插件数据按你勾选的带入；' +
              (result.secretsIncluded ? '包含明文 API 凭据，请妥善保管。' : '未包含 API 凭据。')
            : '只含程序本体。要连插件与对话一起迁移，导出时选「包含用户数据」。',
        },
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const prevPercent =
        progressState.main && typeof progressState.main.percent === 'number' ? progressState.main.percent : 0
      progressState.main = {
        phase: 'error',
        kind: 'main-pack',
        percent: prevPercent,
        error: '打包失败：' + message,
        startedAt,
        result: { ok: false, error: '打包失败：' + message },
      }
    }
  }

  route('/dsh-encapsulation/main-harness/export', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const info = detectMain()
    if (!info.ok) return sendJson(response, 400, { ok: false, error: info.reason })
    if (mainPackRunning) return sendJson(response, 409, { ok: false, error: '已有一个封包任务在进行，请等它完成' })
    if (updateRunning) return sendJson(response, 409, { ok: false, error: '正在更新主 Harness，请等更新完成后再打包' })

    // includeUserData: false | 'essential' | 'all'
    // essential 只带 profiles / sessions / data / 凭据，排除运行时缓存与日志。
    const raw = body.includeUserData
    const includeUserData = raw === 'all' ? 'all' : raw === 'essential' || raw === true ? 'essential' : false

    // 插件数据白名单：不传或不是数组 = 一个都不带（最安全）
    const plugins = Array.isArray(body.plugins) ? body.plugins : null
    // 插件数据（data/ 目录）：勾了才带。**这个参数必须透传下去**——
    // 曾经漏传导致界面上的勾选在 HTTP 路径上完全不生效，恒为"全不带"。
    const dataPlugins = Array.isArray(body.dataPlugins) ? body.dataPlugins : null
    // 明文凭据：必须显式 true 才带
    const includeSecrets = body.includeSecrets === true

    // 导出目录：用户可自定义（outDir），不填就用 savesDir/exports
    const dirInfo = resolveExportDir(body.outDir, PACK_EXPORT_DIR)
    if (dirInfo.error) return sendJson(response, 400, { ok: false, error: dirInfo.error })

    await ensureDir(dirInfo.dir)
    const stamp = packStamp()
    const suffix = includeUserData ? (includeSecrets ? '-full' : '-data') : ''

    // 命名规则刻意用不同前缀，让用户一眼分清手上的是哪种包：
    //   用户harness-*  = 整个 DSH 程序 + 用户数据（解压替换 .dsh，直接跑 exe）
    //   存档包-*       = 一份隔离存档（走「导入封包」，需要 pack.json）
    // 两种包长得很像但用法完全不同，光看内容容易搞混，所以从文件名就开始区分。
    const customName = typeof body.fileName === 'string' ? body.fileName.trim() : ''
    const baseName =
      customName !== ''
        ? '用户harness-' + safeName(customName, 'backup')
        : '用户harness-' + info.version + '-' + stamp + suffix

    const outFile = join(dirInfo.dir, baseName + '.zip')
    // 自定义目录时不再受 savesDir 约束（那是用户点名要的落点）；默认目录仍走原校验
    const guard = dirInfo.custom ? outFile : insideOf(savesDir, outFile)
    if (guard === null) return sendJson(response, 400, { ok: false, error: '导出路径越界' })

    // 初始进度 → 启动后台任务 → POST 立刻返回（不等 1 GB 打包完）。
    const startedAt = Date.now()
    mainPackRunning = true
    progressState.main = {
      phase: 'packing',
      kind: 'main-pack',
      percent: 0,
      writtenBytes: 0,
      expectedBytes: 0,
      startedAt,
    }
    runMainPackTask({ info, outFile: guard, includeUserData, plugins, dataPlugins, includeSecrets, startedAt })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        progressState.main = {
          phase: 'error',
          kind: 'main-pack',
          percent: 0,
          error: '打包失败：' + message,
          startedAt,
          result: { ok: false, error: '打包失败：' + message },
        }
      })
      .finally(() => {
        mainPackRunning = false
      })
    return sendJson(response, 200, { ok: true, started: true, taskId: startedAt })
  })

  // ------------------------------------------------- 主 Harness 版本更新
  //
  // 检测：当前 app.asar 里读到的版本 vs 官方更新 feed（app-update.yml → <channel>.yml）。
  // 更新：下载官方安装程序 → 大小与 sha512 校验 → 通过后启动官方安装向导。
  // 所有结果都给界面一个明确的 ok/upToDate/updateAvailable，界面据此决定按钮是否可点。
  route('/dsh-encapsulation/main-harness/update-info', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    const info = detectMain()
    if (!info.ok) return sendJson(response, 400, { ok: false, error: info.reason })
    const query = tokenizeQuery(new URL(request.url, 'http://127.0.0.1'))
    const refresh = query.get('refresh') === '1' || query.get('refresh') === 'true'
    const result = await getUpdateInfo(info, { force: refresh })
    sendJson(response, 200, {
      ...result,
      currentVersion: info.version,
      installDir: info.installDir,
      product: info.product,
      feedUrl: result.feedUrl || resolveFeedUrl(info.installDir),
    })
  })

  /**
   * 版本更新任务（后台执行）：
   *   检查更新 → 复用/下载并校验安装包 → 关闭第三方插件 → 启动官方安装向导
   *
   * 为什么不在 POST 里同步跑完：下载 300 MB 可能要几分钟，前端 fetch 一直等响应头，
   * 任何一层（浏览器 / 系统代理 / 宿主）超时或断开都会让前端只看到 “Failed to fetch”，
   * 而后端还在跑、用户既看不到进度也看不到真正的失败原因（2026-12-23 用户反馈的
   * 「Failed to fetch + 进度窗 失败 0%」就是这种长请求被断的形态）。
   * 所以 POST 立即返回 started，结果写进 progressState.main.result（kind:'update'），
   * 由前端每 500ms 一次的 /progress 轮询拿到完成通知或错误文本。
   */
  async function runUpdateTask(info, { silent, startedAt }) {
    let file = null
    const fail = (message, extra) => {
      const prevPercent =
        progressState.main && typeof progressState.main.percent === 'number' ? progressState.main.percent : 0
      progressState.main = {
        phase: 'error',
        kind: 'update',
        percent: prevPercent,
        error: message,
        startedAt,
        result: { ok: false, error: message, ...(extra || {}) },
      }
    }
    try {
      const feedUrl = resolveFeedUrl(info.installDir)
      const check = await getUpdateInfo(info, { feedUrl, force: true })
      if (!check.ok) {
        fail(check.error || '检查更新失败')
        return
      }
      if (!check.updateAvailable) {
        progressState.main = {
          phase: 'done',
          kind: 'update',
          percent: 100,
          startedAt,
          result: { ok: true, upToDate: true, currentVersion: info.version, latestVersion: check.latestVersion },
        }
        return
      }
      if (typeof check.downloadUrl !== 'string' || check.downloadUrl === '') {
        fail('更新源没有给出安装包地址')
        return
      }

      const destFile = join(updatesDir, updateFileName(check.downloadUrl, check.latestVersion))
      const guard = insideOf(updatesDir, destFile)
      if (guard === null) {
        fail('更新包落点越界')
        return
      }

      // 同一版本已经下载且校验通过 → 不重复下载 300 MB
      let downloaded
      if (existsSync(guard) && typeof check.sha512 === 'string' && check.sha512 !== '' && (await updateVerify(guard, check.sha512))) {
        downloaded = { ok: true, file: guard, bytes: statSync(guard).size, sha512: check.sha512, cached: true }
        progressState.main = {
          phase: 'updating',
          kind: 'update',
          percent: 100,
          writtenBytes: downloaded.bytes,
          expectedBytes: downloaded.bytes,
          startedAt,
        }
      } else {
        progressState.main = {
          phase: 'updating',
          kind: 'update',
          percent: 0,
          writtenBytes: 0,
          expectedBytes: check.size || 0,
          startedAt,
        }
        downloaded = await downloadUpdate({
          url: check.downloadUrl,
          destFile: guard,
          expectedSha512: check.sha512 || '',
          expectedSize: check.size || 0,
          fetchImpl: updateFetch,
          onProgress: (p) => {
            const total = p.total > 0 ? p.total : 0
            progressState.main = {
              phase: 'updating',
              kind: 'update',
              percent: total > 0 ? Math.min(100, Math.floor((p.bytes / total) * 100)) : 0,
              writtenBytes: p.bytes,
              expectedBytes: total,
              startedAt,
            }
          },
        })
      }
      if (!downloaded.ok) {
        fail(downloaded.error || '下载更新失败', { file: downloaded.file || null })
        return
      }
      file = downloaded.file

      // 防崩：启动安装程序之前，把当前 profile 的所有第三方插件设为关闭（只写盘，不 reload；
      // 新版本第一次启动时只加载官方内核，不再被旧插件拖垮）。备份写在 update-plugin-guard.json。
      let guardResult
      try {
        guardResult = await guardPlugins(guardBackupFile !== '' ? { backupFile: guardBackupFile } : {})
      } catch (error) {
        guardResult = { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      if (guardResult === null || guardResult === undefined || guardResult.ok !== true) {
        const reason = guardResult && guardResult.error ? guardResult.error : '未知错误'
        fail('关闭插件失败（未启动安装程序）：' + reason, { file })
        return
      }
      const guardSummary = {
        changed: guardResult.changed === true,
        profile: guardResult.profile || null,
        bundles: Array.isArray(guardResult.bundlesDisabled) ? guardResult.bundlesDisabled : [],
        entries: Array.isArray(guardResult.entriesDisabled) ? guardResult.entriesDisabled : [],
        backupFile: guardResult.backupFile || null,
      }
      const disabledCount = guardSummary.bundles.length + guardSummary.entries.length

      // 默认走官方交互式安装向导；silent=true 仅用于自动化测试（NSIS /S）。
      const launched = updateLaunch(downloaded.file, { silent })
      if (!launched.ok) {
        // 安装程序没能启动：把刚才的插件禁用回滚，别让用户的 profile 停在一个半更新的状态。
        let restored = false
        if (guardSummary.changed && typeof guardSummary.backupFile === 'string' && guardSummary.backupFile !== '') {
          try {
            const undone = await restoreGuardedPlugins(guardSummary.backupFile)
            restored = Boolean(undone && undone.ok === true)
          } catch {
            /* 回滚失败不覆盖原始错误 */
          }
        }
        fail(
          (launched.error || '启动安装程序失败') +
            (guardSummary.changed ? (restored ? '（插件状态已回滚）' : '（插件状态回滚失败，备份：' + guardSummary.backupFile + '）') : ''),
          { file, pluginsGuard: guardSummary, pluginsRestored: restored },
        )
        return
      }
      updateCheckCache = null
      const guardNote =
        guardSummary.changed
          ? ' 启动前已自动关闭 ' + disabledCount + ' 个第三方插件（bundle ' + guardSummary.bundles.length + ' 个 / 条目 ' + guardSummary.entries.length + ' 个），新版本首次启动不会加载旧插件；需要时在 DSH 的插件管理中重新启用（原配置备份在 ' + guardSummary.backupFile + '）。'
          : ' 当前没有需要关闭的第三方插件。'
      progressState.main = {
        phase: 'done',
        kind: 'update',
        percent: 100,
        writtenBytes: downloaded.bytes,
        expectedBytes: downloaded.bytes,
        startedAt,
        file: downloaded.file,
        result: {
          ok: true,
          upToDate: false,
          currentVersion: info.version,
          latestVersion: check.latestVersion,
          file: downloaded.file,
          bytes: downloaded.bytes,
          cached: downloaded.cached === true,
          launched: true,
          silent,
          pluginsGuard: guardSummary,
          note:
            (silent
              ? '安装程序已启动（静默模式）。安装结束后重新打开 DSH 即完成更新。'
              : '官方安装向导已启动。若向导提示「DeepSeek Harness 正在运行，请先在系统托盘中退出应用后重试」，请先从系统托盘退出 DSH，再重新运行已下载的安装程序（~/.dsh/data/dsh-encapsulation/updates/）。装完重新打开 DSH 即完成更新。用户数据在 ~/.dsh，不受影响。若当前主 Harness 是从迁移包解压的非官方安装，向导会装到默认目录而不是覆盖原目录。') +
            guardNote,
        },
      }
    } catch (error) {
      fail((error instanceof Error ? error.message : String(error)) || '更新失败', file ? { file } : undefined)
    }
  }

  route('/dsh-encapsulation/main-harness/update', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    if (body.confirm !== true) return sendJson(response, 400, { ok: false, error: '更新前需要先确认（confirm=true）' })
    const info = detectMain()
    if (!info.ok) return sendJson(response, 400, { ok: false, error: info.reason })
    if (updateRunning) return sendJson(response, 409, { ok: false, error: '已有一个更新任务在进行，请等它完成' })
    if (mainPackRunning) return sendJson(response, 409, { ok: false, error: '正在打包主 Harness，请等打包完成后再更新' })

    updateRunning = true
    const startedAt = Date.now()
    const silent = body.silent === true
    progressState.main = {
      phase: 'updating',
      kind: 'update',
      percent: 0,
      writtenBytes: 0,
      expectedBytes: 0,
      startedAt,
    }
    // 异步执行；POST 立即返回 200 { started:true }。结果由 /progress 轮询读取
    // （kind:'update' 的 done/error，result 里带与旧同步接口一样的字段）。
    runUpdateTask(info, { silent, startedAt })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        progressState.main = {
          phase: 'error',
          kind: 'update',
          percent: 0,
          error: message,
          startedAt,
          result: { ok: false, error: message },
        }
      })
      .finally(() => {
        updateRunning = false
      })
    return sendJson(response, 200, { ok: true, started: true, taskId: startedAt })
  })

  // 查导出/导入进度（前端在任务进行时轮询）
  // 路径刻意不挂在 /main-harness/ 下：实测宿主 Web 服务在没命中精确路由时会回退到
  // 前缀匹配，/main-harness/progress 会拿到 /main-harness 的整份详情而不是进度。
  route('/dsh-encapsulation/progress', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    sendJson(response, 200, { ok: true, progress: progressState.main })
  })

  // 列出可选择性打包的插件数据（data/ 下的目录）
  route('/dsh-encapsulation/main-harness/data-options', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    sendJson(response, 200, { ok: true, plugins: listDataPlugins() })
  })

  // 导入主 Harness 备份：解压到独立目录，**不覆盖**当前 ~/.dsh
  route('/dsh-encapsulation/main-harness/import', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)

    // 几百 MB 的包不适合走 base64 上传，只接受本机路径
    if (typeof body.path !== 'string' || body.path.trim() === '') {
      return sendJson(response, 400, {
        ok: false,
        error: '需要 path。主 Harness 备份通常有几百 MB，请把 zip 放到本机后填完整路径（也可以直接在资源管理器里解压，效果一样）。',
      })
    }
    const candidate = resolve(body.path)
    if (!existsSync(candidate)) {
      return sendJson(response, 400, { ok: false, error: '找不到文件：' + candidate })
    }

    // 完整性预检：截断的 zip 用 bsdtar 解只会抛一句看不懂的 (-5)，先自己判断
    const intact = await checkZipComplete(candidate)
    if (!intact.ok) {
      return sendJson(response, 400, {
        ok: false,
        error:
          '这个 zip 不完整（' +
          (intact.sizeBytes / 1024 / 1024).toFixed(0) +
          ' MB）：文件末尾没有中央目录结束记录，说明传输被截断了。' +
          '请让对方用网盘或分卷压缩重发，别直接走聊天软件传大文件。',
      })
    }

    const stamp = packStamp()
    // 刻意落到独立目录：绝不覆盖用户正在使用的 ~/.dsh
    const target = join(homedir(), 'dsh-restore-' + stamp)
    await mkdir(target, { recursive: true })

    // 导入进度：解压在 bsdtar 里没法报百分比，用「目标目录已落盘字节 / 压缩包大小」估算。
    // 解出来的数据通常比压缩包大（压缩比 2-3 倍），所以按包体积的 2.5 倍作为预期上限，
    // 到 99% 封顶，真正完成在解压返回后。
    progressState.main = { phase: 'importing', percent: 0, writtenBytes: 0, expectedBytes: 0, startedAt: Date.now() }
    let importedBytes = 0
    const importTicker = setInterval(() => {
      try {
        let total = 0
        const stack = [target]
        while (stack.length > 0) {
          const current = stack.pop()
          for (const item of readdirSync(current, { withFileTypes: true })) {
            const full = join(current, item.name)
            if (item.isDirectory()) stack.push(full)
            else total += statSync(full).size
          }
        }
        importedBytes = total
        const expected = Math.max(1, intact.sizeBytes * 2.5)
        progressState.main = {
          phase: 'importing',
          percent: Math.min(99, Math.floor((total / expected) * 100)),
          writtenBytes: total,
          expectedBytes: Math.round(expected),
          startedAt: progressState.main ? progressState.main.startedAt : Date.now(),
        }
      } catch {
        /* 目录还在建，跳过这一拍 */
      }
    }, 500)
    importTicker.unref?.()

    let unpacked
    try {
      unpacked = await runTar(['-xf', candidate, '-C', target], undefined, tarCommand())
    } finally {
      clearInterval(importTicker)
    }
    if (unpacked.code !== 0) {
      progressState.main = { phase: 'error', percent: 0, error: '解压失败', startedAt: Date.now() }
      return sendJson(response, 400, { ok: false, error: '解压失败（不是有效的 zip？）', output: unpacked.output })
    }
    progressState.main = { phase: 'done', percent: 100, file: target, startedAt: Date.now() }

    const hasApp = existsSync(join(target, 'dsh-home'))
    const hasUserData = existsSync(join(target, '.dsh'))
    if (!hasApp && !hasUserData) {
      return sendJson(response, 400, {
        ok: false,
        error: '解压结果里既没有 dsh-home 也没有 .dsh，这不像是主 Harness 备份',
      })
    }

    return sendJson(response, 200, {
      ok: true,
      restoredTo: target,
      hasApp,
      hasUserData,
      hint: hasUserData
        ? '已还原到独立目录，没有动你当前的 ~/.dsh。要启用这份数据：关闭 DSH → 备份现有 .dsh → 用还原目录里的 .dsh 替换它。'
        : '已还原程序目录，dsh-home 可放到任意位置直接运行。',
    })
  })

  // ---------------------------------------------------------------- 运行时
  route('/dsh-encapsulation/harness/status', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    sendJson(response, 200, { ok: true, running: runtime.list() })
  })

  route('/dsh-encapsulation/harness/start', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const found = await loadSave(body.id)
    const info = await runtime.start(found)
    sendJson(response, 200, { ok: true, runtime: info })
  })

  route('/dsh-encapsulation/harness/stop', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const found = await loadSave(body.id)
    const snapshot = await runtime.stop(found.save.id)
    sendJson(response, 200, { ok: true, stopped: snapshot !== null, runtime: snapshot })
  })

  // ---------------------------------------------------------------- 日志
  route('/dsh-encapsulation/log', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    const query = tokenizeQuery(new URL(request.url, 'http://127.0.0.1'))
    const found = await loadSave(query.get('id'))
    const live = runtime.logTail(found.save.id, 200)
    if (live !== '') return sendJson(response, 200, { ok: true, live: true, text: live })
    const logDir = insideOf(savesDir, join(savesDir, found.save.id, 'logs'))
    if (logDir === null || !existsSync(logDir)) return sendJson(response, 200, { ok: true, live: false, text: '' })
    const files = (await readdir(logDir)).filter((name) => name.endsWith('.log')).sort()
    if (files.length === 0) return sendJson(response, 200, { ok: true, live: false, text: '' })
    const text = await readFile(join(logDir, files[files.length - 1]), 'utf8')
    sendJson(response, 200, { ok: true, live: false, file: files[files.length - 1], text: text.slice(-40_000) })
  })


  // ---------------------------------------------------------------- 存档凭据
  // 只碰 <dsh-home>/.credentials.yaml 的 refs 段（DEEPSEEK_API_KEY 等），
  // 保留 records 与其他内容；明文只进不出，读接口一律返回掩码。

  function parseRefs(text) {
    const lines = String(text).split(/\r?\n/)
    const refs = []
    let inRefs = false
    for (const line of lines) {
      if (/^refs:\s*$/.test(line)) {
        inRefs = true
        continue
      }
      if (inRefs) {
        if (/^\S/.test(line) && line.trim() !== '') {
          inRefs = false
          continue
        }
        const match = /^  ([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line)
        if (match !== null) {
          const raw = match[2].trim()
          const value = raw.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')
          refs.push({ ref: match[1], value })
        }
      }
    }
    return refs
  }

  function maskOf(value) {
    const text = String(value)
    if (text.length <= 10) return text.slice(0, 2) + '****'
    return text.slice(0, 6) + '****' + text.slice(-4)
  }

  function setRefValue(text, ref, value) {
    const lines = String(text).split(/\r?\n/)
    const line = '  ' + ref + ': ' + JSON.stringify(value)
    const refsIndex = lines.findIndex((item) => /^refs:\s*$/.test(item))
    if (refsIndex === -1) return text.trimEnd() + '\nrefs:\n' + line + '\n'
    let end = lines.length
    for (let index = refsIndex + 1; index < lines.length; index += 1) {
      if (/^\S/.test(lines[index]) && lines[index].trim() !== '') {
        end = index
        break
      }
    }
    const target = lines.findIndex((item, index) => index > refsIndex && index < end && new RegExp('^  ' + ref + ':').test(item))
    if (target !== -1) lines[target] = line
    else lines.splice(end, 0, line)
    return lines.join('\n')
  }

  function removeRefValue(text, ref) {
    const lines = String(text).split(/\r?\n/)
    const pattern = new RegExp('^  ' + ref + ':')
    return lines.filter((item) => !pattern.test(item)).join('\n')
  }

  async function saveHomeOf(saveId) {
    const found = await loadSave(saveId)
    const harness = found.save.harness
    const raw = harness === null || harness === undefined ? join(found.save.id, 'dsh-home') : harness.dshHome || join(found.save.id, 'dsh-home')
    const home = insideOf(savesDir, join(savesDir, raw))
    if (home === null) throw new Error('DSH_HOME 不在存档目录内：' + String(raw))
    return { home, file: join(home, '.credentials.yaml'), save: found.save }
  }

  route('/dsh-encapsulation/secrets', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    const query = tokenizeQuery(new URL(request.url, 'http://127.0.0.1'))
    const target = await saveHomeOf(query.get('id'))
    if (!existsSync(target.file)) return sendJson(response, 200, { ok: true, refs: [], file: target.file })
    const text = await readFile(target.file, 'utf8')
    const refs = parseRefs(text).map((item) => ({ ref: item.ref, masked: maskOf(item.value), set: item.value !== '' }))
    sendJson(response, 200, { ok: true, refs, file: target.file })
  })

  route('/dsh-encapsulation/secrets/set', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
    const value = typeof body.value === 'string' ? body.value.trim() : ''
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(ref)) return sendJson(response, 400, { ok: false, error: 'ref 名不合法（字母数字 _ . -）' })
    if (value === '' || value.length > 500 || /[\r\n]/.test(value)) return sendJson(response, 400, { ok: false, error: '密钥不能为空、不能含换行' })
    const target = await saveHomeOf(body.id)
    await mkdir(target.home, { recursive: true })
    const text = existsSync(target.file) ? await readFile(target.file, 'utf8') : 'version: 1\nrecords: {}\nrefs:\n'
    await writeFile(target.file, setRefValue(text, ref, value), 'utf8')
    sendJson(response, 200, { ok: true, ref, masked: maskOf(value) })
  })

  route('/dsh-encapsulation/secrets/unset', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(ref)) return sendJson(response, 400, { ok: false, error: 'ref 名不合法' })
    const target = await saveHomeOf(body.id)
    if (!existsSync(target.file)) return sendJson(response, 200, { ok: true })
    const text = await readFile(target.file, 'utf8')
    await writeFile(target.file, removeRefValue(text, ref), 'utf8')
    sendJson(response, 200, { ok: true })
  })



  /** 市场里的 spec 只允许「不是 shell 元字符」的写法，避免命令行注入。 */
  function safeSpec(spec) {
    if (typeof spec !== 'string') return ''
    const trimmed = spec.trim()
    if (trimmed === '' || trimmed.length > 300) return ''
    // 空格、引号、反引号、以及 cmd.exe 的元字符；中文路径与 @ / : # + ~ % 放行。
    const banned = new Set([
      32, 9, 10, 13, 34, 39, 96, 36, 38, 124, 59, 60, 62,
      40, 41, 91, 93, 123, 125, 42, 63, 33, 94, 92,
    ])
    for (const char of trimmed) {
      if (banned.has(char.codePointAt(0))) return ''
    }
    return trimmed
  }

  function runPackageManager(cwd, args) {
    return new Promise((resolveRun) => {
      const pm = packageManagerCommand(args)
      const command = pm.command
      const argv = pm.args
      let output = ''
      let child = null
      try {
        child = spawn(command, argv, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (error) {
        resolveRun({ code: -1, output: error instanceof Error ? error.message : String(error) })
        return
      }
      child.stdout?.on('data', (chunk) => {
        output += chunk.toString('utf8')
        if (output.length > 200_000) output = output.slice(-100_000)
      })
      child.stderr?.on('data', (chunk) => {
        output += chunk.toString('utf8')
        if (output.length > 200_000) output = output.slice(-100_000)
      })
      child.once('exit', (code) => resolveRun({ code: code ?? -1, output }))
      child.once('error', (error) => resolveRun({ code: -1, output: output + String(error) }))
    })
  }

  async function installIntoProfile(profileDir, spec) {
    if (!existsSync(join(profileDir, 'package.json'))) {
      throw new Error('这个存档还没有 profile 目录：' + profileDir)
    }
    const manifestFile = join(profileDir, 'package.json')
    const readManifest = async () => JSON.parse(await readFile(manifestFile, 'utf8'))
    const before = Object.keys((await readManifest()).dependencies || {})
    const result = await runPackageManager(profileDir, ['add', spec])
    if (result.code !== 0) {
      return { ok: false, output: result.output, code: result.code }
    }
    const manifest = await readManifest()
    const after = Object.keys(manifest.dependencies || {})
    const added = after.filter((name) => before.indexOf(name) === -1)
    const target = added.length > 0 ? added[added.length - 1] : after[after.length - 1]
    if (target === undefined) return { ok: false, output: result.output, code: 0 }

    // 让 dsh 启动时把它当成 profile bundle 加载
    manifest.dsh = manifest.dsh || {}
    manifest.dsh.profile = manifest.dsh.profile || {}
    const bundles = Array.isArray(manifest.dsh.profile.bundles) ? manifest.dsh.profile.bundles : []
    if (bundles.indexOf(target) === -1) bundles.push(target)
    manifest.dsh.profile.bundles = bundles
    await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
    return { ok: true, output: result.output, packageName: target, bundles }
  }

  // ---------------------------------------------------------------- 安装插件
  // 两个目标：
  //   harness —— 装进当前 DSH profile（宿主 pluginManager.installBundle）
  //   save    —— 记进某份存档的插件清单（saves/<id>/plugins.json），随该存档装配
  route('/dsh-encapsulation/install', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const target = body.target === 'harness' ? 'harness' : body.target === 'save' ? 'save' : ''
    const spec = typeof body.spec === 'string' ? body.spec.trim() : ''
    if (target === '') return sendJson(response, 400, { ok: false, error: 'target 只能是 harness 或 save' })
    if (spec === '') return sendJson(response, 400, { ok: false, error: '缺少插件 spec' })

    if (target === 'harness') {
      const manager = typeof getPluginManager === 'function' ? getPluginManager() : null
      if (manager === null || manager === undefined) {
        return sendJson(response, 503, { ok: false, error: '当前宿主没有 pluginManager 服务，主 Harness 安装走「插件 → 添加插件」' })
      }
      try {
        const result = await manager.installBundle(spec)
        return sendJson(response, 200, { ok: true, target: 'harness', spec, result })
      } catch (error) {
        return sendJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }

    const specSafe = safeSpec(spec)
    if (specSafe === '') return sendJson(response, 400, { ok: false, error: '插件 spec 含不允许的字符：' + spec })

    // 防止套娃：这份插件自己不能装进存档 —— 否则存档实例里又多一个「存档管理」，
    // 再往里装又是一层。只允许装到主 Harness。
    const identity = (String(specSafe) + ' ' + String(body.pluginId || '') + ' ' + String(body.name || '')).toLowerCase()
    if (identity.includes(SELF_PACKAGE)) {
      return sendJson(response, 400, {
        ok: false,
        error: SELF_PACKAGE + ' 是当前这份插件本身，不能装进存档（会套娃）；要装请选「主 Harness」',
      })
    }

    const found = await loadSave(body.saveId)
    const harness = found.save.harness
    const home = insideOf(savesDir, join(savesDir, harness === null || harness === undefined ? join(found.save.id, 'dsh-home') : harness.dshHome || join(found.save.id, 'dsh-home')))
    if (home === null) return sendJson(response, 400, { ok: false, error: 'DSH_HOME 不在存档目录内' })
    const profileDir = join(home, 'profiles', profileName)
    try {
      const existing = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
      const existingBundles = existing?.dsh?.profile?.bundles
      if (Array.isArray(existingBundles) && existingBundles.includes(SELF_PACKAGE)) {
        return sendJson(response, 400, { ok: false, error: '这份存档里已经装过 ' + SELF_PACKAGE + '（会套娃），已拒绝' })
      }
    } catch {
      /* profile 不存在时交给下面 installIntoProfile 报错 */
    }

    const install = await installIntoProfile(profileDir, specSafe)
    if (!install.ok) {
      return sendJson(response, 502, {
        ok: false,
        error: '装进存档 profile 失败（pnpm add 退出码 ' + String(install.code) + '）',
        output: String(install.output || '').slice(-4000),
      })
    }

    const current = await store.readPlugins(found.save.id)
    const candidate = {
      id: String(body.pluginId || install.packageName || body.name || specSafe),
      version: String(body.version || 'latest'),
      displayName: String(body.displayName || body.name || specSafe),
      kind: 'cordis-plugin',
      spec: specSafe,
      source: String(body.source || 'market'),
    }
    const next = installPlugin(current.plugins, candidate, new Date().toISOString())
    await store.writePlugins(found.save.id, next)
    sendJson(response, 200, {
      ok: true,
      target: 'save',
      saveId: found.save.id,
      saveName: found.save.name,
      installedPackage: install.packageName,
      bundles: install.bundles,
      profileDir,
      restartRequired: true,
      plugins: next,
      summary: summarizePlugins(next),
    })
  })


  // ---------------------------------------------------------------- 封包（导出 / 导入）
  // 一个封包 = 存档定义 + DSH_HOME（可选含会话 / 凭据）+ 运行时（可选）+ 插件依赖（可选），
  // 打成一个 zip；里面必有 pack.json，导入时靠它识别。

  const PACK_FORMAT = 'dshpcl.pack/1'

  async function statOf(file) {
    const info = await stat(file)
    return { size: info.size, mtime: info.mtime }
  }
  const PACK_EXPORT_DIR = join(savesDir, 'exports')

  /**
   * 当前正在跑的导出/导入任务进度。
   *
   * 为什么放在模块级而不是请求作用域：前端要在导出请求还没返回时轮询进度，
   * 两个请求之间只能靠进程内的共享状态通信。
   * 同一时刻只允许一个导出（按钮 disabled 已保证），所以单槽位够用。
   *
   * 结构：`{ phase, percent, writtenBytes, expectedBytes, startedAt, error, file }`
   */
  const progressState = { main: null, pack: null }
  const PACK_TMP_DIR = join(savesDir, '.pack-tmp')

  function packStamp() {
    const now = new Date()
    const pad = (value) => String(value).padStart(2, '0')
    return (
      String(now.getFullYear()) +
      pad(now.getMonth() + 1) +
      pad(now.getDate()) +
      '-' +
      pad(now.getHours()) +
      pad(now.getMinutes()) +
      pad(now.getSeconds())
    )
  }

  function safeName(text, fallback) {
    const cleaned = String(text || '')
      .replace(/[\\/:*?"<>|\s]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
    return cleaned === '' ? fallback : cleaned
  }

  function tarExecutable() {
    return tarCommand()
  }

  function runTar(args, cwd, command) {
    return new Promise((resolveRun) => {
      let output = ''
      let child = null
      try {
        child = spawn(command || tarExecutable(), args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (error) {
        resolveRun({ code: -1, output: error instanceof Error ? error.message : String(error) })
        return
      }
      child.stdout?.on('data', (chunk) => {
        output += chunk.toString('utf8')
      })
      child.stderr?.on('data', (chunk) => {
        output += chunk.toString('utf8')
      })
      child.once('exit', (code) => resolveRun({ code: code ?? -1, output: output.slice(-4000) }))
      child.once('error', (error) => resolveRun({ code: -1, output: output + String(error) }))
    })
  }

  // 导出：把 saves/<id> 里需要的东西按选项搬进 staging，再打成 zip
  route('/dsh-encapsulation/pack/export', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const found = await loadSave(body.id)
    const save = found.save
    const home = insideOf(savesDir, join(savesDir, save.harness === null || save.harness === undefined
      ? join(save.id, 'dsh-home')
      : save.harness.dshHome || join(save.id, 'dsh-home')))
    if (home === null || !existsSync(home)) return sendJson(response, 400, { ok: false, error: '存档没有 DSH_HOME：' + String(save.id) })

    const include = {
      runtime: body.includeRuntime === true,
      deps: body.includeDeps === true,
      sessions: body.includeSessions === true,
      secrets: body.includeSecrets === true,
    }

    const stamp = packStamp()
    const staging = join(PACK_TMP_DIR, save.id + '-' + stamp)
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })

    // 导出目录：用户可自定义（outDir），不填就用 savesDir/exports
    const dirInfo = resolveExportDir(body.outDir, PACK_EXPORT_DIR)
    if (dirInfo.error) return sendJson(response, 400, { ok: false, error: dirInfo.error })
    await ensureDir(dirInfo.dir)

    try {
      // 存档定义
      await writeFile(join(staging, 'save.dsave.json'), await readFile(found.file, 'utf8'), 'utf8')

      // DSH_HOME（按选项过滤）
      const homeDest = join(staging, 'dsh-home')
      await cp(home, homeDest, {
        recursive: true,
        filter: (source) => {
          const rel = source.slice(home.length).replace(/\\/g, '/')
          if (rel === '') return true
          if (!include.sessions && (rel.startsWith('/sessions') || rel.startsWith('/storages/session_projcache') || rel.startsWith('/attachments'))) return false
          if (!include.secrets && rel === '/.credentials.yaml') return false
          if (!include.deps && rel.includes('/node_modules')) return false
          return true
        },
      })

      // 运行时（harness 安装目录，含 node_modules）
      if (include.runtime && save.harness !== null && save.harness !== undefined) {
        const installDir = insideOf(savesDir, join(savesDir, save.harness.installDir || ''))
        if (installDir !== null && existsSync(installDir)) {
          await cp(installDir, join(staging, 'harness'), { recursive: true })
        }
      }

      // 插件清单
      const plugins = await store.readPlugins(save.id)
      await writeFile(join(staging, 'plugins.json'), JSON.stringify(plugins, null, 2) + '\n', 'utf8')

      const pack = {
        format: PACK_FORMAT,
        createdAt: new Date().toISOString(),
        save: {
          id: save.id,
          name: save.name,
          note: save.note,
          isolation: save.isolation,
          harness: save.harness,
        },
        includes: include,
        plugins: summarizePlugins(plugins.plugins),
        source: { platform: process.platform, node: process.version, profile: profileName },
      }
      await writeFile(join(staging, 'pack.json'), JSON.stringify(pack, null, 2) + '\n', 'utf8')

      // 和主 Harness 的「用户harness-」前缀区分开：这是隔离存档，走「导入封包」
      const customName = typeof body.fileName === 'string' ? body.fileName.trim() : ''
      const fileName =
        customName !== ''
          ? '存档包-' + safeName(customName, 'save') + archiveExtension()
          : '存档包-' + safeName(save.name, save.id) + '-' + stamp + archiveExtension()
      const target = join(dirInfo.dir, fileName)
      // 自定义目录时不再受 savesDir 约束（用户点名要的落点）；默认目录仍走原校验
      if (!dirInfo.custom && insideOf(savesDir, target) === null) {
        return sendJson(response, 400, { ok: false, error: '导出路径越界' })
      }
      const packer = createArchive(target, staging)
      const result = await runTar(packer.args, undefined, packer.command)
      if (result.code !== 0 || !existsSync(target)) {
        return sendJson(response, 500, { ok: false, error: '打包失败', output: result.output })
      }
      const info = await statOf(target)
      sendJson(response, 200, {
        ok: true,
        file: target,
        name: fileName,
        bytes: info.size,
        includes: include,
      })
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  // 列出已导出的封包
  route('/dsh-encapsulation/pack/list', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    if (!existsSync(PACK_EXPORT_DIR)) return sendJson(response, 200, { ok: true, dir: PACK_EXPORT_DIR, packs: [] })
    const names = await readdir(PACK_EXPORT_DIR)
    const packs = []
    for (const name of names) {
      if (!/\.(zip|tar\.gz|tgz)$/i.test(name)) continue
      const file = join(PACK_EXPORT_DIR, name)
      try {
        const info = await statOf(file)
        packs.push({ name, file, bytes: info.size, modifiedAt: info.mtime.toISOString() })
      } catch {
        /* 跳过读不到的 */
      }
    }
    packs.sort((left, right) => (left.modifiedAt < right.modifiedAt ? 1 : -1))
    sendJson(response, 200, { ok: true, dir: PACK_EXPORT_DIR, packs })
  })

  // 导入：接受 base64 上传或服务器路径，解压后识别 pack.json
  route('/dsh-encapsulation/pack/import', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request, 256 * 1024 * 1024)
    await mkdir(PACK_TMP_DIR, { recursive: true })
    const stamp = packStamp()
    const uploadDir = join(PACK_TMP_DIR, 'import-' + stamp)
    await rm(uploadDir, { recursive: true, force: true })
    await mkdir(uploadDir, { recursive: true })

    let zipPath = ''
    try {
      if (typeof body.path === 'string' && body.path.trim() !== '') {
        const direct = insideOf(savesDir, join(savesDir, body.path))
        const inExports = insideOf(savesDir, join(PACK_EXPORT_DIR, body.path))
        if (direct !== null && existsSync(direct)) zipPath = direct
        else if (inExports !== null && existsSync(inExports)) zipPath = inExports
        else return sendJson(response, 400, { ok: false, error: '找不到封包：' + body.path })
      } else if (typeof body.dataBase64 === 'string' && body.dataBase64 !== '') {
        const buffer = Buffer.from(body.dataBase64, 'base64')
        if (buffer.length === 0) return sendJson(response, 400, { ok: false, error: '上传的封包是空的' })
        // 封包容器按「内容魔数」判定，不靠文件名，也不要一律补 .zip：
        // Linux 导出的封包是 tar.gz（见 platform.archiveFormat），以前强行命名为 .zip 后
        // extractArchive() 会把 tar.gz 当 zip 解，Linux → Linux 的「上传封包文件」导入必失败。
        const rawName = typeof body.fileName === 'string' && body.fileName.trim() !== '' ? body.fileName.trim() : 'pack'
        const gzipMagic = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b
        const zipMagic = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b
        const container = gzipMagic ? 'tar.gz' : zipMagic ? 'zip' : /\.(tar\.gz|tgz)$/i.test(rawName) ? 'tar.gz' : 'zip'
        const safe = safeName(rawName, 'pack')
        const hasTarExt = /\.(tar\.gz|tgz)$/i.test(safe)
        const hasZipExt = /\.zip$/i.test(safe)
        const uploadName = container === 'tar.gz'
          ? (hasTarExt ? safe : safe + '.tar.gz')
          : (hasZipExt ? safe : safe + '.zip')
        zipPath = join(uploadDir, uploadName)
        await writeFile(zipPath, buffer)
      } else {
        return sendJson(response, 400, { ok: false, error: '需要 dataBase64 或 path' })
      }

      const extractDir = join(uploadDir, 'x')
      await mkdir(extractDir, { recursive: true })
      const unpacker = extractArchive(zipPath, extractDir)

      // 存档导入的进度：解压期间盯目标目录已落盘字节，按压缩包体积的 2.5 倍估算上限
      let zipSize = 0
      try {
        zipSize = statSync(zipPath).size
      } catch {
        zipSize = 0
      }
      progressState.pack = { phase: 'importing', percent: 0, writtenBytes: 0, expectedBytes: 0, startedAt: Date.now() }
      const packImportTicker = setInterval(() => {
        try {
          let total = 0
          const stack = [extractDir]
          while (stack.length > 0) {
            const current = stack.pop()
            for (const item of readdirSync(current, { withFileTypes: true })) {
              const full = join(current, item.name)
              if (item.isDirectory()) stack.push(full)
              else total += statSync(full).size
            }
          }
          const expected = Math.max(1, zipSize * 2.5)
          progressState.pack = {
            phase: 'importing',
            percent: Math.min(99, Math.floor((total / expected) * 100)),
            writtenBytes: total,
            expectedBytes: Math.round(expected),
            startedAt: progressState.pack ? progressState.pack.startedAt : Date.now(),
          }
          progressState.main = progressState.pack
        } catch {
          /* 目录还在建 */
        }
      }, 500)
      packImportTicker.unref?.()

      let unpacked
      if (unpacker.native === 'zip') {
        // Linux：进程内用 node:zlib 解压，不再依赖外部 unzip
        try {
          await extractZip(zipPath, extractDir)
          unpacked = { code: 0, output: '' }
        } catch (err) {
          unpacked = { code: 1, output: err && err.message ? err.message : String(err) }
        }
      } else {
        unpacked = await runTar(unpacker.args, undefined, unpacker.command)
      }
      if (unpacked.code !== 0) {
        clearInterval(packImportTicker)
        progressState.pack = { phase: 'error', percent: 0, error: '解压失败', startedAt: Date.now() }
        return sendJson(response, 400, { ok: false, error: '解压失败（不是有效的 zip？）', output: unpacked.output })
      }
      clearInterval(packImportTicker)
      progressState.pack = { phase: 'done', percent: 100, startedAt: Date.now() }

      const packFile = join(extractDir, 'pack.json')
      if (!existsSync(packFile)) {
        return sendJson(response, 400, { ok: false, error: '这个压缩包里没有 pack.json，不是 dsh-encapsulation 封包' })
      }
      const pack = JSON.parse(await readFile(packFile, 'utf8'))
      if (pack.format !== PACK_FORMAT) {
        return sendJson(response, 400, { ok: false, error: '封包格式不认识：' + String(pack.format) })
      }

      const savedFile = join(extractDir, 'save.dsave.json')
      if (!existsSync(savedFile)) {
        return sendJson(response, 400, { ok: false, error: '封包里缺少 save.dsave.json' })
      }
      const rawSave = JSON.parse(await readFile(savedFile, 'utf8'))
      const parsed = parseSaveFile(rawSave)
      if (!parsed.ok) return sendJson(response, 400, { ok: false, error: '封包里的存档定义无效：' + parsed.error })

      // 新 id：撞了就加后缀
      const listed = await store.listSaves()
      const taken = new Set(listed.saves.map((item) => item.save.id))
      const baseId = parsed.save.id
      let newId = baseId
      if (taken.has(newId)) {
        let index = 2
        while (taken.has(baseId + '-' + index)) index += 1
        newId = baseId + '-' + index
      }

      const targetDir = insideOf(savesDir, join(savesDir, newId))
      if (targetDir === null) return sendJson(response, 400, { ok: false, error: '存档路径越界：' + newId })
      await rm(targetDir, { recursive: true, force: true })
      await mkdir(targetDir, { recursive: true })

      const importedHome = join(extractDir, 'dsh-home')
      if (existsSync(importedHome)) await cp(importedHome, join(targetDir, 'dsh-home'), { recursive: true })
      const importedHarness = join(extractDir, 'harness')
      if (existsSync(importedHarness)) await cp(importedHarness, join(targetDir, 'harness'), { recursive: true })

      // 存档定义：改 id / 名称 / 隔离路径前缀
      const nextSave = {
        ...rawSave,
        id: newId,
        name: String(rawSave.name || newId) + (newId === baseId ? '' : '（导入）'),
        isolation: {
          ...(rawSave.isolation || {}),
          workspace: newId + '/workspace',
          runtimeRoot: newId + '/runtime',
        },
      }
      if (nextSave.harness && typeof nextSave.harness === 'object') {
        nextSave.harness = {
          ...nextSave.harness,
          installDir: 'harness',
          dshHome: 'dsh-home',
        }
      }
      await mkdir(join(targetDir, 'workspace'), { recursive: true })
      const saveFile = join(savesDir, newId + '.dsave.json')
      await writeFile(saveFile, JSON.stringify(nextSave, null, 2) + '\n', 'utf8')

      // 插件清单
      const pluginsFile = join(extractDir, 'plugins.json')
      if (existsSync(pluginsFile)) {
        try {
          const imported = JSON.parse(await readFile(pluginsFile, 'utf8'))
          if (Array.isArray(imported.plugins)) {
            await store.writePlugins(newId, imported.plugins)
          }
        } catch {
          /* 清单坏了就算了，存档本体已恢复 */
        }
      }

      sendJson(response, 200, {
        ok: true,
        id: newId,
        name: nextSave.name,
        file: saveFile,
        dir: targetDir,
        includes: pack.includes || {},
        hasRuntime: existsSync(join(targetDir, 'harness')),
        plugins: summarizePlugins((await store.readPlugins(newId)).plugins),
      })
    } finally {
      await rm(uploadDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })



  /** pnpm 10+ 默认拦 postinstall：从报错里取出包名（跨行、到 help 为止），合并放行。 */
  function parseIgnoredBuilds(output) {
    const text = String(output || '')
    const start = text.search(/Ignored build scripts:/i)
    if (start === -1) return []
    let rest = text.slice(start + 'Ignored build scripts:'.length)
    const stop = rest.search(/\bhelp:\s|\n\s*\n/)
    if (stop !== -1) rest = rest.slice(0, stop)
    const names = []
    for (const raw of rest.split(/[,\n]/)) {
      const item = raw.trim()
      if (item === '') continue
      const name = item.replace(/@[^@]+$/, '').trim()
      if (name !== '' && names.indexOf(name) === -1) names.push(name)
    }
    return names
  }

  async function readAllowBuilds(dir) {
    const file = join(dir, 'pnpm-workspace.yaml')
    if (!existsSync(file)) return []
    try {
      const text = await readFile(file, 'utf8')
      const names = []
      for (const line of text.split(/\r?\n/)) {
        const match = /^\s+'?([^\s':]+)'?:\s*true\s*$/.exec(line)
        if (match !== null && names.indexOf(match[1]) === -1) names.push(match[1])
      }
      return names
    } catch {
      return []
    }
  }

  async function writeAllowBuilds(dir, names) {
    const merged = (await readAllowBuilds(dir)).slice()
    for (const name of names) if (merged.indexOf(name) === -1) merged.push(name)
    const lines = ['packages:', '  - .', 'allowBuilds:']
    for (const name of merged) lines.push("  '" + name + "': true")
    await writeFile(join(dir, 'pnpm-workspace.yaml'), lines.join('\n') + '\n', 'utf8')
  }

  // ---------------------------------------------------------------- 安装运行时
  // 给存档装一份 dsh 本体（别人第一次用也能从零跑起来）：
  //   <saves>/<id>/harness 里 pnpm add @deepseek-ai/dsh@<version>，再把入口写回 dsave。
  route('/dsh-encapsulation/harness/install', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const found = await loadSave(body.id)
    const save = found.save
    const rawVersion = typeof body.version === 'string' && body.version.trim() !== '' ? body.version.trim() : 'latest'
    if (!/^[A-Za-z0-9._-]+$/.test(rawVersion)) {
      return sendJson(response, 400, { ok: false, error: '版本号不合法：' + rawVersion })
    }

    const harnessDir = insideOf(savesDir, join(savesDir, save.id, 'harness'))
    if (harnessDir === null) return sendJson(response, 400, { ok: false, error: '运行时目录越界' })
    await mkdir(harnessDir, { recursive: true })
    const manifestFile = join(harnessDir, 'package.json')
    if (!existsSync(manifestFile)) {
      await writeFile(manifestFile, JSON.stringify({ name: 'harness', private: true }, null, 2) + '\n', 'utf8')
    }

    const spec = '@deepseek-ai/dsh@' + rawVersion
    let installed = await runPackageManager(harnessDir, ['add', spec])
    for (let attempt = 0; attempt < 3 && installed.code !== 0; attempt += 1) {
      const ignored = parseIgnoredBuilds(installed.output)
      if (ignored.length === 0) break
      // dsh 自带原生依赖（node-pty / koffi / protobufjs 等）需要构建脚本，
      // 只放行这次安装里被拦下的包，合并进存档自己的 pnpm-workspace.yaml，不碰全局配置。
      await writeAllowBuilds(harnessDir, ignored)
      installed = await runPackageManager(harnessDir, ['add', spec])
    }
    if (installed.code !== 0) {
      return sendJson(response, 502, {
        ok: false,
        error: '安装运行时失败（pnpm add 退出码 ' + String(installed.code) + '）',
        output: String(installed.output || '').slice(-4000),
      })
    }

    const pkgDir = join(harnessDir, 'node_modules', '@deepseek-ai', 'dsh')
    if (!existsSync(pkgDir)) {
      return sendJson(response, 502, { ok: false, error: '包装完了但找不到 @deepseek-ai/dsh' })
    }
    let version = rawVersion
    let entryRel = join('node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    try {
      const manifest = JSON.parse(await readFile(join(pkgDir, 'package.json'), 'utf8'))
      if (typeof manifest.version === 'string') version = manifest.version
      const bin = manifest.bin
      if (typeof bin === 'string') entryRel = join('node_modules', '@deepseek-ai', 'dsh', bin)
      else if (bin && typeof bin === 'object' && typeof bin.dsh === 'string') entryRel = join('node_modules', '@deepseek-ai', 'dsh', bin.dsh)
    } catch {
      /* 用默认入口 */
    }
    const entryAbs = join(harnessDir, entryRel)
    if (!existsSync(entryAbs)) {
      return sendJson(response, 502, { ok: false, error: '找不到运行时入口：' + entryAbs })
    }

    const nextHarness = {
      packageName: '@deepseek-ai/dsh',
      version,
      installDir: save.id + '/harness',
      entry: save.id + '/harness/' + entryRel.replace(/\\/g, '/'),
      dshHome: save.id + '/dsh-home',
      command: 'web',
      args: [],
    }
    const raw = JSON.parse(await readFile(found.file, 'utf8'))
    raw.harness = nextHarness
    await writeFile(found.file, JSON.stringify(raw, null, 2) + '\n', 'utf8')
    await mkdir(insideOf(savesDir, join(savesDir, save.id, 'dsh-home')), { recursive: true })
    await mkdir(insideOf(savesDir, join(savesDir, save.isolation.workspace)), { recursive: true })

    sendJson(response, 200, {
      ok: true,
      id: save.id,
      version,
      entry: nextHarness.entry,
      installDir: save.id + '/harness',
    })
  })

  // ---------------------------------------------------------------- 打开运行时界面
  // 桌面宿主会拦 window.open，所以「启动后弹界面」由 Host 交给系统默认浏览器：
  // 只接受本机 http(s) 地址，别的一律拒绝（不做任意命令转发）。
  route('/dsh-encapsulation/open', async (request, response) => {
    if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' })
    const body = await readBody(request)
    const raw = typeof body.url === 'string' ? body.url.trim() : ''
    let parsed = null
    try {
      parsed = new URL(raw)
    } catch {
      parsed = null
    }
    if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return sendJson(response, 400, { ok: false, error: '只接受 http(s) 地址' })
    }
    const host = parsed.hostname
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
      return sendJson(response, 403, { ok: false, error: '只允许打开本机运行时地址' })
    }
    // 不能用 explorer.exe 直接吃 URL：Windows 会把它当路径，弹出的是资源管理器。
    // rundll32 的 FileProtocolHandler 才是「把地址交给默认浏览器」。
    const opener = openCommand(parsed.href)
    const command = opener.command
    const args = opener.args
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
      child.unref()
    } catch (error) {
      return sendJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
    sendJson(response, 200, { ok: true, opened: parsed.href, via: command })
  })

  // ---------------------------------------------------------------- 目录信息
  route('/dsh-encapsulation/paths', async (request, response) => {
    if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: '只接受 GET' })
    const query = tokenizeQuery(new URL(request.url, 'http://127.0.0.1'))
    const id = normalizeSaveId(query.get('id'))
    if (id === null) return sendJson(response, 400, { ok: false, error: '存档 id 不合法' })
    const found = await loadSave(id)
    sendJson(response, 200, {
      ok: true,
      savesDir,
      harnessDir: found.save.harness === null ? null : insideOf(savesDir, join(savesDir, found.save.harness.installDir)),
      workspace: insideOf(savesDir, join(savesDir, found.save.isolation.workspace)),
      dshHome: found.save.harness === null ? null : insideOf(savesDir, join(savesDir, found.save.harness.dshHome)),
    })
  })

  return {
    dispose() {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch {
          /* 已被宿主卸载 */
        }
      }
      disposers.length = 0
    },
  }
}

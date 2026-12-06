/**
 * dsh-encapsulation / store —— 唯一碰文件系统的一层。
 *
 * 所有路径都从 `savesDir` 派生，读写前先把 id 过 `core.normalizeSaveId`，
 * 并且只碰这三个位置：
 *   <savesDir>/<id>.dsave.json
 *   <savesDir>/<id>/plugins.json
 *   <cacheFile>（市场索引缓存，默认放在 DSH 的 data 目录）
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  MARKET_CACHE_FORMAT,
  PLUGINS_FILE,
  SAVE_FILE_EXTENSION,
  emptyPlugins,
  normalizeSaveId,
  parsePluginsFile,
  parseSaveFile,
  serializePlugins,
} from './core.js'

function insideOf(root, target) {
  const base = resolve(root)
  const full = resolve(target)
  return full === base || full.startsWith(base + (process.platform === 'win32' ? '\\' : '/')) ? full : null
}

export function createStore(options) {
  const savesDir = resolve(String(options.savesDir))
  const cacheFile = resolve(String(options.cacheFile))
  const fetchTimeoutMs = Number(options.fetchTimeoutMs || 8000)

  function pluginsPath(saveId) {
    const id = normalizeSaveId(saveId)
    if (id === null) throw new Error('存档 id 不合法：' + String(saveId))
    const full = insideOf(savesDir, join(savesDir, id, PLUGINS_FILE))
    if (full === null) throw new Error('拒绝写 saves 之外的路径：' + String(saveId))
    return full
  }

  async function listSaves() {
    if (!existsSync(savesDir)) return { dir: savesDir, saves: [], errors: [] }
    const entries = await readdir(savesDir, { withFileTypes: true })
    const saves = []
    const errors = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(SAVE_FILE_EXTENSION)) continue
      const file = join(savesDir, entry.name)
      try {
        const parsed = parseSaveFile(JSON.parse(await readFile(file, 'utf8')))
        if (!parsed.ok) errors.push({ file: entry.name, error: parsed.error })
        else saves.push({ file: entry.name, save: parsed.save })
      } catch (error) {
        errors.push({ file: entry.name, error: error instanceof Error ? error.message : String(error) })
      }
    }
    saves.sort((a, b) => a.save.id.localeCompare(b.save.id))
    return { dir: savesDir, saves, errors }
  }

  async function readSave(saveId) {
    const id = normalizeSaveId(saveId)
    if (id === null) throw new Error('存档 id 不合法：' + String(saveId))
    // 文件名不一定等于 id（真实存档里是「存档1.dsave.json」这种），
    // 所以按解析后的 save.id 匹配，而不是拼 <id>.dsave.json。
    const listed = await listSaves()
    const hit = listed.saves.find((item) => item.save.id === id)
    if (hit === undefined) throw new Error('没有这份存档：' + id)
    const file = insideOf(savesDir, join(savesDir, hit.file))
    if (file === null) throw new Error('存档路径越界：' + hit.file)
    return { file, save: hit.save }
  }

  async function readPlugins(saveId) {
    const id = normalizeSaveId(saveId)
    if (id === null) throw new Error('存档 id 不合法：' + String(saveId))
    const file = pluginsPath(id)
    if (!existsSync(file)) return emptyPlugins(id)
    const parsed = parsePluginsFile(JSON.parse(await readFile(file, 'utf8')), id)
    if (!parsed.ok) throw new Error(parsed.error)
    return parsed.file
  }

  async function writePlugins(saveId, plugins) {
    const id = normalizeSaveId(saveId)
    if (id === null) throw new Error('存档 id 不合法：' + String(saveId))
    const file = pluginsPath(id)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, serializePlugins({ saveId: id, plugins }), 'utf8')
    return file
  }

  async function readMarketCache() {
    if (!existsSync(cacheFile)) return null
    try {
      const raw = JSON.parse(await readFile(cacheFile, 'utf8'))
      if (raw['format'] !== MARKET_CACHE_FORMAT) return null
      if (!Array.isArray(raw['plugins']) || raw['plugins'].length === 0) return null
      return {
        url: typeof raw['url'] === 'string' ? raw['url'] : '',
        fetchedAt: typeof raw['fetchedAt'] === 'string' ? raw['fetchedAt'] : '',
        plugins: raw['plugins'],
      }
    } catch {
      return null
    }
  }

  async function writeMarketCache(url, plugins, fetchedAt) {
    await mkdir(dirname(cacheFile), { recursive: true })
    await writeFile(cacheFile, JSON.stringify({ format: MARKET_CACHE_FORMAT, url, fetchedAt, plugins }, null, 2), 'utf8')
  }

  /** 打远端索引（8 秒超时）；失败不抛给调用方语义之外的东西，由上层决定回退。 */
  async function fetchJson(url) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), fetchTimeoutMs)
    try {
      const response = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error('索引源返回 HTTP ' + response.status)
      return await response.json()
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    savesDir,
    cacheFile,
    pluginsPath,
    listSaves,
    readSave,
    readPlugins,
    writePlugins,
    readMarketCache,
    writeMarketCache,
    fetchJson,
  }
}

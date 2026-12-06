/**
 * dsh-encapsulation / core —— 纯逻辑，不碰文件系统，node --test 直接覆盖。
 *
 * 这一层把 DPCL（启动器）的「存档 → 隔离 → 插件清单 → 市场」四件事抽出来，
 * 让 DSH 侧也能用同一套口径读写它们：
 *
 *   saves/<id>.dsave.json   一份存档（id / name / harness / isolation / providers）
 *   saves/<id>/plugins.json 这份存档装了哪些插件（按存档隔离）
 *   市场索引（format 1）     name / title / description / versions[{version, source}]
 *
 * 设计口径：
 *  - **只读优先**：所有解析器都宽容（缺字段给默认值），只有「不像」才报错；
 *  - **写入按最小改动**：装/卸载只动自己的清单，绝不改存档文件本体；
 *  - **路径安全**：saveId 与插件 id 都过正则，绝不接受 .. / 盘符 / 分隔符。
 */

export const SAVE_FILE_EXTENSION = '.dsave.json'
export const PLUGINS_FILE = 'plugins.json'
export const PLUGINS_FORMAT = 'dshpcl.save-plugins/1'
export const MARKET_CACHE_FORMAT = 'dshpcl.market-cache/1'
export const MARKET_INDEX_URL = 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json'

const SAVE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const PLUGIN_ID_PATTERN = /^@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?$/

/** 存档 id：不允许空、不允许 ..、不允许分隔符。 */
export function normalizeSaveId(raw) {
  const id = String(raw == null ? '' : raw).trim()
  if (id === '' || id === '.' || id === '..') return null
  if (!SAVE_ID_PATTERN.test(id)) return null
  if (id.includes('..')) return null
  return id
}

export function normalizePluginId(raw) {
  const id = String(raw == null ? '' : raw).trim()
  return PLUGIN_ID_PATTERN.test(id) ? id : null
}

/** 远端本地化文本：字符串或 { zh, en }。 */
export function localizedOf(value, prefer = 'zh') {
  if (typeof value === 'string') return value.trim()
  if (typeof value !== 'object' || value === null) return ''
  const record = value
  const order = [prefer, 'zh', 'zh-CN', 'zh-Hans', 'en', 'en-US']
  for (const key of order) {
    const candidate = record[key]
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
  }
  for (const candidate of Object.values(record)) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
  }
  return ''
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function asBool(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 解析一份存档文件。宽容：坏字段降级成默认值，只有「顶层不是对象」或「没有 id」才失败。
 * 返回 { ok, save } / { ok:false, error }。
 */
export function parseSaveFile(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: '存档文件顶层必须是对象。' }
  }
  const record = raw
  const id = normalizeSaveId(record['id'])
  if (id === null) return { ok: false, error: '存档缺少合法的 id：' + String(record['id']) }

  const isolation = typeof record['isolation'] === 'object' && record['isolation'] !== null ? record['isolation'] : {}
  const harness = typeof record['harness'] === 'object' && record['harness'] !== null ? record['harness'] : null
  const agents = Array.isArray(record['agents']) ? record['agents'] : []
  const providers = Array.isArray(record['providers']) ? record['providers'] : []

  return {
    ok: true,
    save: {
      id,
      name: asString(record['name'], id),
      note: asString(record['note']),
      createdAt: asString(record['createdAt']),
      isolation: {
        workspace: asString(isolation['workspace']),
        runtimeRoot: asString(isolation['runtimeRoot']),
        port: asString(isolation['port'], 'auto'),
        shareDaemon: asBool(isolation['shareDaemon'], false),
      },
      harness: harness === null
        ? null
        : {
            packageName: asString(harness['packageName']),
            version: asString(harness['version']),
            installDir: asString(harness['installDir']),
            entry: asString(harness['entry']),
            dshHome: asString(harness['dshHome']),
            command: asString(harness['command'], 'web'),
          },
      agents: agents.length,
      providers: providers.map((item) => asString(item && item['id'])).filter((item) => item !== ''),
    },
  }
}

/**
 * 隔离自检 —— 与 DPCL 的五条同口径（插件侧拿不到「在跑实例」，那一条降级为提示）。
 * 每条 { key, ok, label, detail }。
 */
export function isolationOf(save) {
  const workspaceOk = save.isolation.workspace.startsWith(save.id + '/')
  const runtimeOk = save.isolation.runtimeRoot.startsWith(save.id + '/')
  const portOk = save.isolation.port === 'auto' || /^\d+$/.test(save.isolation.port)
  const daemonOk = save.isolation.shareDaemon === false
  const harnessOk = save.harness !== null && save.harness.packageName !== ''
  return [
    {
      key: 'workspace',
      ok: workspaceOk,
      label: '独立工作区',
      detail: workspaceOk ? 'saves/' + save.isolation.workspace : '工作区不在存档目录下：' + (save.isolation.workspace || '(空)'),
    },
    {
      key: 'runtime',
      ok: runtimeOk,
      label: '独立实例根',
      detail: runtimeOk ? 'saves/' + save.isolation.runtimeRoot : '实例根不在存档目录下：' + (save.isolation.runtimeRoot || '(空)'),
    },
    {
      key: 'port',
      ok: portOk,
      label: '端口不复用',
      detail: portOk ? '端口 ' + save.isolation.port : '端口值不合法：' + save.isolation.port,
    },
    {
      key: 'daemon',
      ok: daemonOk,
      label: '不共享 daemon',
      detail: daemonOk ? '自己的实例根，不 attach 别的 daemon' : '会 attach 当前 Shell 的 daemon',
    },
    {
      key: 'harness',
      ok: harnessOk,
      label: '运行时',
      detail: harnessOk ? save.harness.packageName + '@' + save.harness.version : '这份存档没装运行时',
    },
  ]
}

export function summarizeSave(save) {
  const checks = isolationOf(save)
  const failed = checks.filter((item) => !item.ok).length
  return {
    id: save.id,
    name: save.name,
    harness: save.harness === null ? null : save.harness.packageName + '@' + save.harness.version,
    isolated: failed === 0,
    failed,
    checks,
  }
}

/** 运行时需要的环境变量计划（只读；插件不代起进程）。 */
export function envPlanOf(save) {
  const root = 'saves/' + save.id
  return {
    DSH_HOME: save.harness === null ? root + '/dsh-home' : save.harness.dshHome || root + '/dsh-home',
    workspace: 'saves/' + save.isolation.workspace,
    runtimeRoot: 'saves/' + save.isolation.runtimeRoot,
    port: save.isolation.port,
    shareDaemon: save.isolation.shareDaemon,
    entry: save.harness === null ? null : save.harness.entry,
    installDir: save.harness === null ? null : save.harness.installDir,
  }
}

/** 这份存档的插件清单；文件不存在时返回空清单。 */
export function emptyPlugins(saveId) {
  return { format: PLUGINS_FORMAT, saveId, plugins: [] }
}

export function parsePluginsFile(raw, saveId) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'plugins.json 顶层必须是对象。' }
  }
  const record = raw
  const format = record['format']
  if (format !== undefined && format !== PLUGINS_FORMAT) {
    return { ok: false, error: 'plugins.json 的 format 不认识：' + String(format) }
  }
  const owner = record['saveId']
  if (owner !== undefined && owner !== saveId) {
    return { ok: false, error: 'plugins.json 属于存档「' + String(owner) + '」，不是「' + saveId + '」' }
  }
  const rows = record['plugins']
  if (!Array.isArray(rows)) return { ok: false, error: 'plugins.json 的 plugins 必须是数组。' }

  const plugins = []
  const seen = new Set()
  const errors = []
  rows.forEach((item, index) => {
    const at = 'plugins[' + index + ']'
    if (typeof item !== 'object' || item === null) {
      errors.push(at + ' 必须是对象。')
      return
    }
    const id = normalizePluginId(item['id'])
    if (id === null) {
      errors.push(at + '.id 不合法：' + String(item['id']))
      return
    }
    if (seen.has(id)) {
      errors.push(at + ' 重复：' + id)
      return
    }
    seen.add(id)
    const version = asString(item['version']).trim()
    if (version === '') {
      errors.push(at + '.version 不能为空。')
      return
    }
    plugins.push({
      id,
      version,
      displayName: asString(item['displayName'], id),
      kind: asString(item['kind'], 'cordis-plugin'),
      enabled: item['enabled'] === undefined ? true : item['enabled'] === true,
      installedAt: asString(item['installedAt']),
      spec: asString(item['spec']),
      source: asString(item['source']),
    })
  })
  if (errors.length > 0) return { ok: false, error: errors.join(' / ') }
  return { ok: true, file: { format: PLUGINS_FORMAT, saveId, plugins } }
}

export function installPlugin(plugins, candidate, now) {
  const id = normalizePluginId(candidate && candidate.id)
  if (id === null) throw new Error('插件 id 不合法：' + String(candidate && candidate.id))
  const version = String((candidate && candidate.version) || '').trim()
  if (version === '') throw new Error('插件版本不能为空。')
  const entry = {
    id,
    version,
    displayName: candidate.displayName || id,
    kind: candidate.kind || 'cordis-plugin',
    enabled: true,
    installedAt: now || new Date().toISOString(),
    spec: candidate.spec || '',
    source: candidate.source || '',
  }
  return plugins.filter((item) => item.id !== id).concat([entry])
}

export function togglePlugin(plugins, id, enabled) {
  return plugins.map((item) => (item.id === id ? Object.assign({}, item, { enabled: Boolean(enabled) }) : item))
}

export function removePlugin(plugins, id) {
  return plugins.filter((item) => item.id !== id)
}

export function summarizePlugins(plugins) {
  const enabled = plugins.filter((item) => item.enabled).length
  return { total: plugins.length, enabled, disabled: plugins.length - enabled, ids: plugins.map((item) => item.id) }
}

export function serializePlugins(file) {
  return JSON.stringify(
    {
      format: PLUGINS_FORMAT,
      saveId: file.saveId,
      plugins: file.plugins.map((item) => ({
        id: item.id,
        version: item.version,
        displayName: item.displayName,
        kind: item.kind,
        enabled: item.enabled,
        installedAt: item.installedAt,
        spec: item.spec,
        source: item.source,
      })),
    },
    null,
    2,
  ) + '\n'
}

// ---------------------------------------------------------------- 市场索引

function compareVersion(a, b) {
  const split = (value) => String(value).split('-')[0].split('.').map((part) => Number(part) || 0)
  const left = split(a)
  const right = split(b)
  for (let index = 0; index < 3; index += 1) {
    const l = left[index] || 0
    const r = right[index] || 0
    if (l !== r) return l < r ? -1 : 1
  }
  const lp = String(a).includes('-')
  const rp = String(b).includes('-')
  if (lp !== rp) return lp ? -1 : 1
  return 0
}

function sourceOf(raw, fallbackUrl) {
  if (typeof raw === 'object' && raw !== null) {
    const type = asString(raw['type']).toLowerCase()
    if (type === 'git') {
      return {
        kind: 'git',
        url: asString(raw['url'], fallbackUrl),
        commit: asString(raw['commit']),
        path: asString(raw['path']),
      }
    }
    if (type === 'npm') return { kind: 'npm', registry: asString(raw['registry']) }
  }
  if (fallbackUrl !== '') return { kind: 'git', url: fallbackUrl, commit: '', path: '' }
  return { kind: 'npm', registry: '' }
}

function versionsOf(entry, repositoryUrl) {
  const list = []
  const rows = entry['versions']
  if (Array.isArray(rows)) {
    for (const item of rows) {
      if (typeof item !== 'object' || item === null) continue
      const version = asString(item['version']).trim()
      if (version === '') continue
      const engines = item['engines']
      list.push({
        version,
        publishTimestamp: typeof item['publishTimestamp'] === 'number' ? item['publishTimestamp'] : 0,
        source: sourceOf(item['source'], repositoryUrl),
        enginesDsh: typeof engines === 'object' && engines !== null ? asString(engines['dsh']) : '',
      })
    }
  }
  if (list.length === 0) {
    const version = asString(entry['version']).trim()
    if (version !== '') {
      list.push({
        version,
        publishTimestamp: typeof entry['publishTimestamp'] === 'number' ? entry['publishTimestamp'] : 0,
        source: sourceOf(entry['source'], repositoryUrl),
        enginesDsh: '',
      })
    }
  }
  list.sort((a, b) => compareVersion(b.version, a.version))
  return list
}

export function parseMarketIndex(raw) {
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
  if (rows === null) throw new Error('这份索引不像插件索引：顶层既不是数组，也没有 plugins / items / bundles 数组。')

  const plugins = []
  const seen = new Set()
  let skipped = 0
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) {
      skipped += 1
      continue
    }
    const name = asString(row['name']).trim()
    if (name === '' || seen.has(name)) {
      skipped += 1
      continue
    }
    const repository = row['repository']
    const repositoryUrl = typeof repository === 'object' && repository !== null
      ? asString(repository['url'])
      : asString(repository)
    const repositoryDirectory = typeof repository === 'object' && repository !== null
      ? asString(repository['directory'])
      : ''
    const versions = versionsOf(row, repositoryUrl)
    if (versions.length === 0) {
      skipped += 1
      continue
    }
    seen.add(name)
    const tags = []
    const rawTags = row['tags'] !== undefined ? row['tags'] : row['keywords']
    if (Array.isArray(rawTags)) {
      for (const item of rawTags) if (typeof item === 'string' && item.trim() !== '') tags.push(item.trim())
    }
    const kind = asString(row['kind'], asString(row['type']))
    if (kind !== '' && tags.indexOf(kind) === -1) tags.push(kind)
    plugins.push({
      name,
      title: localizedOf(row['title']) || name,
      description: localizedOf(row['description']),
      author: localizedOf(row['author']),
      icon: asString(row['icon']),
      repositoryUrl,
      repositoryDirectory,
      tags,
      versions,
      latest: versions[0],
    })
  }
  return { plugins, skipped }
}

/** 安装 spec：npm → name@version；git → github:owner/repo#path。 */
export function specOf(plugin, version) {
  const target = version || plugin.latest
  if (target.source.kind === 'npm') return plugin.name + '@' + target.version
  const url = target.source.url || plugin.repositoryUrl
  const match = /github\.com[/:]((?:[^/]+)\/(?:[^/#]+?))(?:\.git)?(?:[#/]|$)/i.exec(url)
  if (match !== null) {
    const repo = match[1].replace(/\.git$/, '')
    const dir = target.source.path || plugin.repositoryDirectory
    return dir === '' ? 'github:' + repo : 'github:' + repo + '#' + dir
  }
  return plugin.name + '@' + target.version
}

export function filterMarket(plugins, options) {
  const query = String((options && options.query) || '').trim().toLowerCase()
  const tag = (options && options.tag) || null
  const matched = plugins.filter((plugin) => {
    if (tag !== null && tag !== '' && plugin.tags.indexOf(tag) === -1) return false
    if (query === '') return true
    const haystack = [plugin.name, plugin.title, plugin.description, plugin.author].concat(plugin.tags).join(' ').toLowerCase()
    return haystack.indexOf(query) !== -1
  })
  return matched
}

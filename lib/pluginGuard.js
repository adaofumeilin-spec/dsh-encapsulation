/**
 * 主 Harness 更新前的插件保护（防崩）。
 *
 * 背景：DSH 每次大版本更新后，旧第三方插件经常加载失败，甚至把整个界面拖崩。
 * 所以在「启动更新安装程序」之前，把当前主 Harness profile 的所有第三方插件设为**关闭**，
 * 让新版本第一次启动时只跑官方内核；需要哪些插件，用户再从 DSH 的插件管理里逐个启用。
 *
 * 「关闭」= 与 DSH 插件管理器同一套状态，但只写文件、不触发 live reload
 *（更新中不能把正在执行更新的 dsh-encapsulation 自己卸掉）：
 *   1. `package.json` → `dsh.profile.bundles`：移除所有非 `@deepseek-ai/*` 的 bundle
 *      （`@deepseek-ai/*` 是 DSH 内核/官方 bundle，必须保留，否则 harness 起不来）；
 *   2. `cordis.patch.yml`：给文件中所有第三方条目（含 patch 里的 insert 子项）在末尾追加
 *      `- id / name / disabled: true` 覆盖，覆盖 bundle 层与 patch 层 insert 的加载。
 *
 * 写入前把原始 package.json / cordis.patch.yml 全文备份到
 * `~/.dsh/data/dsh-encapsulation/update-plugin-guard.json`；安装程序启动失败时由调用方回滚。
 *
 * 零依赖：cordis.patch.yml 只做「读条目 + 末尾追加」，不重写原有文本与注释。
 *
 * @module dsh-encapsulation/pluginGuard
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readMainHarnessPlugins } from './mainHarness.js'

/** 官方 bundle / 插件（DSH 内核）。这些不能被关闭，否则 DSH 起不来。 */
export function isOfficialName(name) {
  return typeof name === 'string' && name.startsWith('@deepseek-ai/')
}

/** 把 bundles 列表拆成「保留的官方」与「要关闭的第三方」。 */
export function partitionBundles(bundles) {
  const list = Array.isArray(bundles) ? bundles.filter((item) => typeof item === 'string' && item.trim() !== '') : []
  const kept = list.filter((name) => isOfficialName(name))
  const removed = list.filter((name) => !isOfficialName(name))
  return { kept, removed }
}

/** 去掉 YAML 标量的引号/行尾注释。只处理常见形态。 */
export function scalarValue(raw) {
  let value = String(raw === undefined || raw === null ? '' : raw).trim()
  if (value.length >= 2 && value.startsWith('"')) {
    let out = ''
    for (let i = 1; i < value.length; i += 1) {
      const ch = value[i]
      if (ch === '\\' && i + 1 < value.length) {
        out += value[i + 1]
        i += 1
        continue
      }
      if (ch === '"') break
      out += ch
    }
    return out
  }
  if (value.length >= 2 && value.startsWith("'")) {
    const end = value.indexOf("'", 1)
    const inner = end > 0 ? value.slice(1, end) : value.slice(1)
    return inner.replace(/''/g, "'")
  }
  const comment = value.search(/\s#/)
  if (comment >= 0) value = value.slice(0, comment).trim()
  return value
}

/**
 * 扫描 cordis.patch.yml 里所有「带 name 的条目」：顶层 override（`- id: x` + `name:`）与
 * `- insert:` 下的子项（`    - id: x` + `name:`）。
 *
 * 同时收集已经 `disabled: true` 的条目 id（幂等：已禁用的不再重复追加）。
 *
 * 限制：只识别块风格写法；单行 `- { id: x, ... }`、锚点/别名不识别（宁可不处理，不误伤）。
 *
 * @returns `{ entries: {id, name}[], disabledIds: string[] }`
 */
export function scanPatchText(text) {
  const lines = String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n').split('\n')
  const entries = []
  const disabledIds = []
  let mode = 'none' // 'insert' | 'override' | 'none'
  let current = null // { id, name, disabled }
  let itemIndent = null

  const flush = () => {
    if (current !== null) {
      if (current.id !== '') {
        if (current.name !== '') entries.push({ id: current.id, name: current.name })
        if (current.disabled === true && !disabledIds.includes(current.id)) disabledIds.push(current.id)
      }
      current = null
    }
  }

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '')
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const indent = line.match(/^ */)[0].length
    const content = line.slice(indent)

    if (indent === 0) {
      flush()
      itemIndent = null
      if (/^-\s+insert\s*:/.test(content)) {
        mode = 'insert'
        continue
      }
      const match = /^-\s+id\s*:\s*(.+)$/.exec(content)
      if (match !== null) {
        mode = 'override'
        current = { id: scalarValue(match[1]), name: '', disabled: null }
        continue
      }
      mode = 'none'
      continue
    }

    if (mode === 'insert') {
      const isItem = /^-\s+id\s*:\s*(.+)$/.exec(content)
      if (isItem !== null) {
        if (itemIndent === null) itemIndent = indent
        if (indent === itemIndent) {
          flush()
          current = { id: scalarValue(isItem[1]), name: '', disabled: null }
          continue
        }
      }
      // 子项的字段行与子项 `- id:` 同列 + 2（`- ` 占两列）。更深的缩进属于 config 内部。
      if (current !== null && itemIndent !== null && indent === itemIndent + 2) {
        const nameMatch = /^name\s*:\s*(.+)$/.exec(content)
        if (nameMatch !== null && current.name === '') current.name = scalarValue(nameMatch[1])
        const disabledMatch = /^disabled\s*:\s*(.+)$/.exec(content)
        if (disabledMatch !== null) current.disabled = scalarValue(disabledMatch[1]) === 'true'
      }
      continue
    }

    if (mode === 'override' && current !== null && indent === 2) {
      const nameMatch = /^name\s*:\s*(.+)$/.exec(content)
      if (nameMatch !== null && current.name === '') current.name = scalarValue(nameMatch[1])
      const disabledMatch = /^disabled\s*:\s*(.+)$/.exec(content)
      if (disabledMatch !== null) current.disabled = scalarValue(disabledMatch[1]) === 'true'
    }
  }
  flush()
  return { entries, disabledIds }
}

function yamlDoubleQuote(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

/** 在 cordis.patch.yml 末尾追加的 disable 覆盖块（第三方条目）。 */
export function buildDisableBlock(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return ''
  const lines = [
    '',
    '# dsh-encapsulation · 主 Harness 版本更新前自动关闭第三方插件（防止旧插件拖垮新版本）',
    '# 恢复时删除本段，并把 package.json 的 dsh.profile.bundles 恢复为更新前的列表',
  ]
  for (const entry of entries) {
    lines.push('- id: ' + yamlDoubleQuote(entry.id))
    lines.push('  name: ' + yamlDoubleQuote(entry.name))
    lines.push('  disabled: true')
  }
  return lines.join('\n') + '\n'
}

/**
 * 把 disable 块接到 patch 原文后面。
 * 注意空 YAML 序列 `[]` 不能直接跟序列项：遇到 `[]` 时把它去掉（保留文件头注释）。
 */
export function appendDisableBlock(text, block) {
  if (block === '') return String(text === undefined || text === null ? '' : text)
  let base = String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n')
  if (base.trim() === '[]') {
    const comments = base
      .split('\n')
      .filter((line) => line.trim().startsWith('#'))
      .join('\n')
    base = comments === '' ? '' : comments + '\n'
  }
  if (base !== '' && !base.endsWith('\n')) base += '\n'
  return base + block
}

/** 默认备份文件：~/.dsh/data/dsh-encapsulation/update-plugin-guard.json */
export function defaultGuardBackupFile(home = homedir()) {
  return join(home, '.dsh', 'data', 'dsh-encapsulation', 'update-plugin-guard.json')
}

/**
 * 关闭当前主 Harness profile 的所有第三方插件（只写盘，不 reload 正在运行的进程）。
 *
 * @param options.home - 用户主目录（测试可注入）。
 * @param options.profile - profile 名；省略时自动找装了 dsh-encapsulation 的那个 profile。
 * @param options.backupFile - 备份文件路径；省略时用 defaultGuardBackupFile(home)。
 * @returns `{ ok, changed, profile, bundlesDisabled, entriesDisabled, backupFile, keptBundles, error? }`
 */
export async function disableAllPlugins({ home = homedir(), profile = '', backupFile = '' } = {}) {
  const profileName = profile !== '' ? profile : readMainHarnessPlugins(home).profile
  if (profileName === null || profileName === '') {
    return { ok: true, changed: false, profile: null, bundlesDisabled: [], entriesDisabled: [], backupFile: null, keptBundles: [] }
  }
  const profileDir = join(home, '.dsh', 'profiles', profileName)
  const packageFile = join(profileDir, 'package.json')
  const patchFile = join(profileDir, 'cordis.patch.yml')
  if (!existsSync(packageFile)) {
    return { ok: true, changed: false, profile: profileName, bundlesDisabled: [], entriesDisabled: [], backupFile: null, keptBundles: [] }
  }

  let packageBefore
  let manifest
  try {
    packageBefore = await readFile(packageFile, 'utf8')
    manifest = JSON.parse(packageBefore)
  } catch (error) {
    return {
      ok: false,
      error: '读取 profile 的 package.json 失败：' + (error instanceof Error ? error.message : String(error)),
      profile: profileName,
      changed: false,
      bundlesDisabled: [],
      entriesDisabled: [],
      backupFile: null,
    }
  }

  const bundlesBefore = Array.isArray(manifest && manifest.dsh && manifest.dsh.profile && manifest.dsh.profile.bundles)
    ? [...manifest.dsh.profile.bundles]
    : []
  const { kept, removed } = partitionBundles(bundlesBefore)

  let patchBefore
  try {
    patchBefore = await readFile(patchFile, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') patchBefore = '[]\n'
    else {
      return {
        ok: false,
        error: '读取 cordis.patch.yml 失败：' + (error instanceof Error ? error.message : String(error)),
        profile: profileName,
        changed: false,
        bundlesDisabled: [],
        entriesDisabled: [],
        backupFile: null,
      }
    }
  }

  const scanned = scanPatchText(patchBefore)
  const thirdParty = scanned.entries.filter((entry) => !isOfficialName(entry.name))
  const toDisable = []
  const seen = new Set()
  for (const entry of thirdParty) {
    if (scanned.disabledIds.includes(entry.id)) continue
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    toDisable.push(entry)
  }

  const changed = removed.length > 0 || toDisable.length > 0
  if (!changed) {
    return {
      ok: true,
      changed: false,
      profile: profileName,
      bundlesDisabled: [],
      entriesDisabled: [],
      backupFile: null,
      keptBundles: kept,
    }
  }

  const block = buildDisableBlock(toDisable)
  const patchAfter = toDisable.length > 0 ? appendDisableBlock(patchBefore, block) : patchBefore
  const manifestAfter = JSON.parse(JSON.stringify(manifest))
  if (removed.length > 0) {
    manifestAfter.dsh = manifestAfter.dsh || {}
    manifestAfter.dsh.profile = manifestAfter.dsh.profile || {}
    manifestAfter.dsh.profile.bundles = kept
  }
  const packageAfter = removed.length > 0 ? JSON.stringify(manifestAfter, null, 2) + '\n' : packageBefore

  const backup = backupFile !== '' ? backupFile : defaultGuardBackupFile(home)
  try {
    await mkdir(dirname(backup), { recursive: true })
    await writeFile(
      backup,
      JSON.stringify(
        {
          version: 1,
          createdAt: new Date().toISOString(),
          profile: profileName,
          profileDir,
          packageFile,
          patchFile,
          packageBefore,
          patchBefore,
          bundlesBefore,
          bundlesAfter: kept,
          bundlesDisabled: removed,
          entriesDisabled: toDisable,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
  } catch (error) {
    return {
      ok: false,
      error: '写入插件备份失败（未改动任何配置）：' + (error instanceof Error ? error.message : String(error)),
      profile: profileName,
      changed: false,
      bundlesDisabled: [],
      entriesDisabled: [],
      backupFile: null,
    }
  }

  try {
    if (removed.length > 0) await writeFile(packageFile, packageAfter, 'utf8')
    if (toDisable.length > 0) await writeFile(patchFile, patchAfter, 'utf8')
  } catch (error) {
    // 写到一半失败：用备份回滚，避免 profile 半改状态
    try {
      await writeFile(packageFile, packageBefore, 'utf8')
      await writeFile(patchFile, patchBefore, 'utf8')
    } catch {
      /* 回滚失败也把原始错误报出去 */
    }
    return {
      ok: false,
      error: '写入 profile 失败（已回滚）：' + (error instanceof Error ? error.message : String(error)),
      profile: profileName,
      changed: false,
      bundlesDisabled: [],
      entriesDisabled: [],
      backupFile: backup,
    }
  }

  return {
    ok: true,
    changed: true,
    profile: profileName,
    bundlesDisabled: removed,
    entriesDisabled: toDisable,
    backupFile: backup,
    keptBundles: kept,
  }
}

/** 回滚 disableAllPlugins：把备份里的 package.json 与 cordis.patch.yml 原文写回。 */
export async function restorePlugins(backupFile) {
  if (typeof backupFile !== 'string' || backupFile === '') return { ok: false, error: '缺少备份文件路径' }
  try {
    const backup = JSON.parse(await readFile(backupFile, 'utf8'))
    if (typeof backup.packageFile !== 'string' || typeof backup.packageBefore !== 'string') {
      return { ok: false, error: '备份文件缺少 package.json 原文' }
    }
    await writeFile(backup.packageFile, backup.packageBefore, 'utf8')
    if (typeof backup.patchFile === 'string' && typeof backup.patchBefore === 'string') {
      await writeFile(backup.patchFile, backup.patchBefore, 'utf8')
    }
    return { ok: true, profile: backup.profile || null, backupFile }
  } catch (error) {
    return { ok: false, error: '回滚插件配置失败：' + (error instanceof Error ? error.message : String(error)) }
  }
}

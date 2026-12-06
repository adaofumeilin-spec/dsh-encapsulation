/**
 * dsh-encapsulation / runtime —— 存档里的 Harness 运行时进程管理。
 *
 * 一个存档 = 一个隔离实例：自己的 DSH_HOME、自己的工作区、自己的端口。
 * 这一层只做四件事：起进程、记状态、留日志、收进程树；不碰存档文件本体。
 *
 * 两个必须踩过的坑：
 *  1. **`process.execPath` 在桌面端是 Electron 启动器，不是 node**。直接拿它跑
 *     `<entry>` 会以 Electron 身份启动并一路报错；这里先解析真正的 node。
 *  2. **`dsh` 0.2.x 要求显式 `--profile <name>`**，否则 `error: --profile <name> is required`。
 *     存档的 `dsh-home/profiles/web` 就是它的 profile 目录，默认用 `web`。
 */
import { spawn } from 'node:child_process'
import { existsSync, createWriteStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { delimiter, join, resolve } from 'node:path'
import { killTreeCommand } from './platform.js'

const READY_TIMEOUT_MS = 40_000
const URL_PATTERN = /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?\??[^\s'"]*/i

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close(() => reject(new Error('cannot determine a free port')))
        return
      }
      const { port } = address
      server.close(() => resolvePort(port))
    })
  })
}

/** 真正的 node：显式配置 → PATH → 非 Electron 的 execPath。 */
function resolveNodeExecutable() {
  const explicit = process.env['DSH_PCL_NODE'] || process.env['NODE_BINARY'] || ''
  if (explicit !== '' && existsSync(explicit)) return explicit
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node'
  const dirs = String(process.env['PATH'] || '').split(delimiter).filter((item) => item !== '')
  const selfDir = resolve(process.execPath, '..')
  for (const dir of [selfDir, ...dirs]) {
    const candidate = join(dir, exeName)
    if (existsSync(candidate)) return candidate
  }
  if (!/electron/i.test(process.execPath)) return process.execPath
  return exeName
}


/**
 * 预置「预览版说明」的确认位，避免每次启动都弹那个文档弹窗。
 * 该确认位是 Client 设置 ui-settings-general.welcomeNoticeVersion，落在
 * <dsh-home>/profiles/<profile>/cordis.patch.yml；已经写过就不动。
 */
async function ensureWelcomeAck(patchFile) {
  if (!existsSync(patchFile)) return false
  let text = ''
  try {
    text = await readFile(patchFile, 'utf8')
  } catch {
    return false
  }
  if (/welcomeNoticeVersion\s*:/.test(text)) return false
  const lines = text.split(/\r?\n/)
  const index = lines.findIndex((line) => /^- id:\s*ui-settings-general\s*$/.test(line))
  let next = ''
  if (index === -1) {
    next = text.trimEnd() + '\n' + [
      '- id: ui-settings-general',
      '  name: "@deepseek-ai/dsh-client-ui-settings-general"',
      '  config:',
      '    welcomeNoticeVersion: "2026-09-28.1"',
    ].join('\n') + '\n'
  } else {
    const configIndex = lines.slice(index + 1).findIndex((line) => /^  config:\s*$/.test(line))
    if (configIndex !== -1) {
      lines.splice(index + 1 + configIndex + 1, 0, '    welcomeNoticeVersion: "2026-09-28.1"')
    } else {
      lines.splice(index + 1, 0, '  config:', '    welcomeNoticeVersion: "2026-09-28.1"')
    }
    next = lines.join('\n')
  }
  await writeFile(patchFile, next, 'utf8')
  return true
}

function insideOf(root, target) {
  const base = resolve(root)
  const full = resolve(target)
  return full === base || full.startsWith(base + (process.platform === 'win32' ? '\\' : '/')) ? full : null
}

function tailOf(text, limit = 240) {
  const rows = String(text).split(/\r?\n/).filter((row) => row.trim() !== '')
  return rows.slice(-limit).join('\n')
}

export function createRuntimeManager(options) {
  const savesDir = resolve(String(options.savesDir))
  const profileName = options.profileName || process.env['DSH_PCL_PROFILE'] || 'web'
  const nodeExecutable = resolveNodeExecutable()
  /** @type {Map<string, { info: any, child: import('node:child_process').ChildProcess, logPath: string, buffer: string }>} */
  const running = new Map()

  function infoOf(saveId) {
    const entry = running.get(saveId)
    return entry === undefined ? null : { ...entry.info }
  }

  function list() {
    return [...running.values()]
      .filter((entry) => entry.child.exitCode === null)
      .map((entry) => ({ ...entry.info }))
  }

  function logTail(saveId, limit = 200) {
    const entry = running.get(saveId)
    if (entry !== undefined) return tailOf(entry.buffer, limit)
    return ''
  }

  /**
   * 起一个存档的 Harness。
   * @param {{ id: string, save: any, file: string }} found
   */
  async function start(found) {
    const saveId = found.save.id
    const existing = running.get(saveId)
    if (existing !== undefined && existing.stopping !== true && existing.child.exitCode === null && existing.info.status !== 'failed') {
      return { ...existing.info }
    }

    const harness = found.save.harness
    if (harness === null || harness === undefined) {
      throw new Error('这个存档还没装运行时（先在 dshPCL 里给这份存档装一个版本）')
    }
    const entry = insideOf(savesDir, join(savesDir, harness.entry || ''))
    if (entry === null || !existsSync(entry)) throw new Error('运行时入口不存在：' + String(harness.entry || '(空)'))
    const home = insideOf(savesDir, join(savesDir, harness.dshHome || join(saveId, 'dsh-home')))
    const workspace = insideOf(savesDir, join(savesDir, found.save.isolation.workspace))
    if (home === null) throw new Error('DSH_HOME 不在存档目录内：' + String(harness.dshHome))
    if (workspace === null) throw new Error('工作区不在存档目录内：' + String(found.save.isolation.workspace))
    await mkdir(home, { recursive: true })
    await mkdir(workspace, { recursive: true })
    // 预置预览版说明的确认位（写失败不影响启动）
    await ensureWelcomeAck(join(home, 'profiles', profileName, 'cordis.patch.yml')).catch(() => false)

    const logDir = join(savesDir, saveId, 'logs')
    await mkdir(logDir, { recursive: true })
    const logPath = join(logDir, 'run-' + Date.now() + '.log')
    const logStream = createWriteStream(logPath, { flags: 'a' })

    const port = await freePort()
    const args = [
      entry,
      '--profile',
      profileName,
      '--port',
      String(port),
      '--no-open',
      ...(Array.isArray(harness.args) ? harness.args : []),
    ]
    const child = spawn(nodeExecutable, args, {
      cwd: workspace,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        DSH_HOME: home,
        DSH_PCL_SAVE_ID: saveId,
        PORT: String(port),
      },
    })

    const info = {
      saveId,
      pid: child.pid ?? null,
      port,
      url: null,
      status: 'starting',
      startedAt: new Date().toISOString(),
      logPath,
      command: [nodeExecutable, ...args].join(' '),
      cwd: workspace,
      dshHome: home,
      profile: profileName,
    }
    const state = { info, child, logPath, buffer: '' }
    running.set(saveId, state)

    const onChunk = (chunk) => {
      const text = chunk.toString('utf8')
      state.buffer += text
      if (state.buffer.length > 400_000) state.buffer = state.buffer.slice(-200_000)
      logStream.write(text)
      const match = URL_PATTERN.exec(text)
      if (match !== null && state.info.url === null) {
        state.info.url = match[0]
        state.info.status = 'running'
      }
    }
    child.stdout?.on('data', onChunk)
    child.stderr?.on('data', onChunk)

    child.once('exit', (code, signal) => {
      state.info.status = state.stopping === true || code === 0 ? 'stopped' : 'failed'
      state.info.exitCode = code
      state.info.signal = signal ?? null
      state.info.stoppedAt = new Date().toISOString()
      const line = '[dshpcl] 运行时退出：code=' + String(code) + ' signal=' + String(signal) + '\n'
      state.buffer += line
      logStream.write(line)
      logStream.end()
      setTimeout(() => {
        if (running.get(saveId) === state) running.delete(saveId)
      }, 3000)
    })
    child.once('error', (error) => {
      state.info.status = 'failed'
      state.info.error = error instanceof Error ? error.message : String(error)
      logStream.write('[dshpcl] spawn 失败：' + state.info.error + '\n')
      logStream.end()
    })

    // 等它打印带 token 的 URL（最多 40 秒）；没等到就返回「启动中」，不编造地址。
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (state.info.url !== null) break
      if (state.info.status === 'failed' || state.info.status === 'stopped') break
      await new Promise((r) => setTimeout(r, 250))
    }
    return { ...state.info }
  }

  async function stop(saveId) {
    const state = running.get(saveId)
    if (state === undefined) return null
    state.stopping = true
    const pid = state.child.pid
    if (pid !== undefined && pid !== null) {
      const killer = killTreeCommand(pid)
      await new Promise((done) => {
        const child = spawn(killer.command, killer.args, { windowsHide: true, stdio: 'ignore' })
        child.once('exit', () => done())
        child.once('error', () => done())
      })
    }
    // 等进程真的退出，再把它从表里摘掉：留下一个「已停止但仍显示 running」
    // 的条目会让紧接着的「启动」复用一个正在死的进程，打开一个空页面。
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && state.child.exitCode === null) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    state.info.status = 'stopped'
    state.info.stoppedAt = new Date().toISOString()
    const snapshot = { ...state.info }
    running.delete(saveId)
    return snapshot
  }

  async function dispose() {
    for (const id of [...running.keys()]) {
      try {
        await stop(id)
      } catch {
        /* 尽力而为 */
      }
    }
    running.clear()
  }

  return { list, infoOf, logTail, start, stop, dispose, savesDir, nodeExecutable }
}

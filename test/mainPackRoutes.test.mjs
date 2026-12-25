import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createRoutes } from '../lib/routes.js'
import { createRuntimeManager } from '../lib/runtime.js'
import { createStore } from '../lib/store.js'

/**
 * 主 Harness 打包（「封包+数据」）路由的集成测试。
 * 用注入的 packMainHarness stub 代替真实 tar（不写 1 GB），但走真实的 HTTP 路由、
 * progressState 与后台任务调度 —— 验证「POST 立即返回 started，结果靠 /progress 轮询」。
 */
async function fixture(packImpl) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mainpack-routes-'))
  const savesDir = join(root, 'saves')
  await mkdir(savesDir, { recursive: true })

  const routes = new Map()
  const disposers = []
  const webServer = {
    register(route) {
      routes.set(route.path, route.handler)
      const dispose = () => routes.delete(route.path)
      disposers.push(dispose)
      return dispose
    },
  }
  const store = createStore({ savesDir, cacheFile: join(root, 'cache.json'), fetchTimeoutMs: 2000 })
  const runtime = createRuntimeManager({ savesDir })

  const state = { calls: [], gate: null }
  const packMainHarness = async (options) => {
    state.calls.push(options)
    if (typeof options.onProgress === 'function') {
      options.onProgress({ phase: 'packing', percent: 40, writtenBytes: 400, expectedBytes: 1000 })
    }
    if (state.gate) await state.gate
    return await packImpl(options)
  }

  const created = createRoutes({
    webServer,
    store,
    runtime,
    log: () => undefined,
    marketIndexUrl: 'https://example.invalid/index.json',
    fetchTimeoutMs: 2000,
    fallbackSavesDir: savesDir,
    getPluginManager: () => null,
    profileName: 'web',
    detectMainHarness: () => ({
      ok: true,
      exe: 'D:/dsh-home/DeepSeek Harness.exe',
      installDir: 'D:/dsh-home',
      asar: 'D:/dsh-home/resources/app.asar',
      product: '@deepseek-ai/dsh-desktop',
      version: '0.2.2-rc.5',
      runtime: null,
    }),
    packMainHarness,
  })

  const server = http.createServer((request, response) => {
    const path = String(request.url || '/').split('?')[0]
    const handler = routes.get(path)
    if (handler === undefined) {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end('{"ok":false}')
      return
    }
    handler(request, response)
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()

  return {
    root,
    state,
    base: 'http://127.0.0.1:' + String(port),
    async close() {
      created.dispose()
      for (const dispose of disposers) dispose()
      await runtime.dispose()
      await new Promise((resolveClose) => server.close(resolveClose))
      await rm(root, { recursive: true, force: true })
    },
  }
}

async function call(base, path, body) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, json: JSON.parse(text) }
}

async function waitProgress(base, predicate = (p) => p && p.kind === 'main-pack' && (p.phase === 'done' || p.phase === 'error'), timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const { json } = await call(base, '/dsh-encapsulation/progress')
    last = json.progress
    if (predicate(last)) return last
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 10))
  }
  throw new Error('progress timeout: ' + JSON.stringify(last))
}

test('main export：POST 立即返回 started；/progress 给出 packing → done + 完整结果', async () => {
  const env = await fixture(async () => ({
    ok: true,
    includedPlugins: ['cross-plugin'],
    secretsIncluded: true,
    skippedUnreadable: ['locked.dat'],
  }))
  try {
    const started = await call(env.base, '/dsh-encapsulation/main-harness/export', {
      includeUserData: 'essential',
      plugins: ['cross-plugin'],
      dataPlugins: ['data-a'],
      includeSecrets: true,
      fileName: 'backup',
    })
    assert.equal(started.status, 200, JSON.stringify(started.json))
    assert.equal(started.json.ok, true)
    assert.equal(started.json.started, true)
    assert.equal(typeof started.json.taskId, 'number')

    const progress = await waitProgress(env.base)
    assert.equal(progress.phase, 'done', JSON.stringify(progress))
    assert.equal(progress.kind, 'main-pack')
    assert.equal(progress.percent, 100)
    const result = progress.result
    assert.equal(result.ok, true)
    assert.equal(result.includeUserData, 'essential')
    assert.deepEqual(result.plugins, ['cross-plugin'])
    assert.equal(result.includeSecrets, true)
    assert.deepEqual(result.skippedUnreadable, ['locked.dat'])
    assert.ok(String(result.file).endsWith('.zip'))
    assert.match(result.file, /用户harness-backup/)
    assert.match(result.note, /包含明文 API 凭据/)

    assert.equal(env.state.calls.length, 1)
    const opts = env.state.calls[0]
    assert.equal(opts.includeUserData, 'essential')
    assert.deepEqual(opts.plugins, ['cross-plugin'])
    assert.deepEqual(opts.dataPlugins, ['data-a'])
    assert.equal(opts.includeSecrets, true)
    assert.equal(opts.installDir, 'D:/dsh-home')
  } finally {
    await env.close()
  }
})

test('main export：打包未完成时 POST 已返回；进度为 packing；打包中重复请求 409', async () => {
  const env = await fixture(async () => ({
    ok: true,
    includedPlugins: [],
    secretsIncluded: false,
    skippedUnreadable: [],
  }))
  try {
    let release
    env.state.gate = new Promise((resolveGate) => {
      release = resolveGate
    })
    const t0 = Date.now()
    const started = await call(env.base, '/dsh-encapsulation/main-harness/export', { includeUserData: false })
    assert.equal(started.status, 200)
    assert.equal(started.json.started, true)
    assert.ok(Date.now() - t0 < 2000, 'POST 不应等打包完成')

    const mid = await call(env.base, '/dsh-encapsulation/progress')
    assert.equal(mid.json.progress.kind, 'main-pack')
    assert.equal(mid.json.progress.phase, 'packing')

    const again = await call(env.base, '/dsh-encapsulation/main-harness/export', { includeUserData: false })
    assert.equal(again.status, 409)
    assert.match(again.json.error, /包任务在进行/)

    release()
    const done = await waitProgress(env.base)
    assert.equal(done.phase, 'done', JSON.stringify(done))
    assert.equal(done.result.includeUserData, false)
    assert.match(done.result.note, /只含程序本体/)
  } finally {
    await env.close()
  }
})

test('main export：打包失败 → progress.error 保留进度百分比并带回 tar 错误', async () => {
  const env = await fixture(async () => ({
    ok: false,
    output: 'tar: Cannot stat locked.dat\nError exit delayed',
  }))
  try {
    const started = await call(env.base, '/dsh-encapsulation/main-harness/export', { includeUserData: 'essential' })
    assert.equal(started.status, 200)
    const progress = await waitProgress(env.base, (p) => p && p.kind === 'main-pack' && p.phase === 'error')
    assert.equal(progress.phase, 'error')
    assert.match(progress.error, /打包失败：tar: Cannot stat locked\.dat/)
    assert.equal(progress.result.ok, false)
    assert.equal(progress.percent, 40, '失败时保留进度百分比，不归零')
  } finally {
    await env.close()
  }
})

test('main export：打包实现抛错 → progress.error 带出错误', async () => {
  const env = await fixture(async () => {
    throw new Error('boom')
  })
  try {
    const started = await call(env.base, '/dsh-encapsulation/main-harness/export', { includeUserData: false })
    assert.equal(started.status, 200)
    const progress = await waitProgress(env.base, (p) => p && p.kind === 'main-pack' && p.phase === 'error')
    assert.match(progress.error, /打包失败：boom/)
    assert.equal(progress.result.ok, false)
  } finally {
    await env.close()
  }
})

test('main export：非法相对目录 → 400，不启动打包任务', async () => {
  const env = await fixture(async () => ({ ok: true }))
  try {
    const response = await call(env.base, '/dsh-encapsulation/main-harness/export', {
      includeUserData: false,
      outDir: 'relative/path',
    })
    assert.equal(response.status, 400)
    assert.equal(response.json.ok, false)
    assert.equal(env.state.calls.length, 0)
  } finally {
    await env.close()
  }
})

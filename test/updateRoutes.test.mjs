import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createRoutes } from '../lib/routes.js'
import { createRuntimeManager } from '../lib/runtime.js'
import { createStore } from '../lib/store.js'

const PAYLOAD = Buffer.from('fake-official-installer-'.repeat(2000))
const PAYLOAD_SHA512 = createHash('sha512').update(PAYLOAD).digest('base64')
const DOWNLOAD_URL = 'https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.2-win-x64.exe'
const FEED_URL = 'https://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml'

function feedYaml(version = '0.3.0-rc.2') {
  return `version: ${version}
files:
  - url: >-
      ${DOWNLOAD_URL}
    size: ${PAYLOAD.length}
    sha512: >-
      ${PAYLOAD_SHA512}
path: >-
  ${DOWNLOAD_URL}
sha512: >-
  ${PAYLOAD_SHA512}
releaseDate: '2026-12-14T07:47:37.226Z'
`
}

async function fixture({ currentVersion = '0.2.2-rc.5', feedVersion = '0.3.0-rc.2' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-routes-'))
  const savesDir = join(root, 'saves')
  await mkdir(savesDir, { recursive: true })
  const updatesDir = join(root, 'updates')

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
  const store = createStore({
    savesDir,
    cacheFile: join(root, 'cache.json'),
    fetchTimeoutMs: 2000,
  })
  const runtime = createRuntimeManager({ savesDir })

  const state = {
    currentVersion,
    feedVersion,
    feedFail: false,
    fetchCalls: [],
    launched: [],
    // 插件保护（更新前关闭所有第三方插件）的注入状态
    guardFail: false,
    launchFail: false,
    guardCalls: [],
    restoreCalls: [],
    order: [],
    guardResult: null,
  }
  const updateFetch = async (url) => {
    state.fetchCalls.push(url)
    if (url === FEED_URL) {
      if (state.feedFail) throw new Error('ENOTFOUND')
      return new Response(feedYaml(state.feedVersion), { status: 200 })
    }
    if (url === DOWNLOAD_URL) {
      return new Response(PAYLOAD, {
        status: 200,
        headers: { 'content-length': String(PAYLOAD.length) },
      })
    }
    return new Response('not found', { status: 404 })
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
      version: state.currentVersion,
      runtime: null,
    }),
    updateFetch,
    launchInstaller: (file, options) => {
      state.order.push('launch')
      if (state.launchFail) return { ok: false, error: 'launch-fail' }
      state.launched.push({ file, options })
      return { ok: true, pid: 4242, args: options && options.silent ? ['/S'] : [] }
    },
    // 测试里绝不碰真实 profile：用注入的 spy 代替真实的 disableAllPlugins。
    disablePlugins: async (options) => {
      state.order.push('guard')
      state.guardCalls.push(options)
      if (state.guardFail) return { ok: false, error: 'guard-fail' }
      if (state.guardResult !== null) return state.guardResult
      return {
        ok: true,
        changed: true,
        profile: 'demo',
        bundlesDisabled: ['some-plugin'],
        entriesDisabled: [{ id: 'compat', name: '@local/compat' }],
        backupFile: '/tmp/fake-update-plugin-guard.json',
      }
    },
    restorePlugins: async (backupFile) => {
      state.order.push('restore')
      state.restoreCalls.push(backupFile)
      return { ok: true }
    },
    updatesDir,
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
    updatesDir,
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

test('update-info：当前 0.2.2-rc.5 对 feed 0.3.0-rc.2 → 可更新，按钮应可点', async () => {
  const env = await fixture()
  try {
    const { status, json } = await call(env.base, '/dsh-encapsulation/main-harness/update-info')
    assert.equal(status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.currentVersion, '0.2.2-rc.5')
    assert.equal(json.latestVersion, '0.3.0-rc.2')
    assert.equal(json.updateAvailable, true)
    assert.equal(json.upToDate, false)
    assert.equal(json.size, PAYLOAD.length)
    assert.ok(json.downloadUrl.endsWith('.exe'))
    assert.equal(json.feedUrl, FEED_URL)
    assert.equal(json.cached, undefined, '首次是实时拉取')
  } finally {
    await env.close()
  }
})

test('update-info：同一版本 + 同一 feed 第二次走缓存；refresh=1 强制重拉', async () => {
  const env = await fixture()
  try {
    await call(env.base, '/dsh-encapsulation/main-harness/update-info')
    const feedCallsAfterFirst = env.state.fetchCalls.filter((u) => u === FEED_URL).length
    assert.equal(feedCallsAfterFirst, 1)

    const second = await call(env.base, '/dsh-encapsulation/main-harness/update-info')
    assert.equal(second.json.cached, true)
    assert.equal(env.state.fetchCalls.filter((u) => u === FEED_URL).length, 1, '缓存命中不应联网')

    const forced = await call(env.base, '/dsh-encapsulation/main-harness/update-info?refresh=1')
    assert.equal(forced.json.cached, undefined)
    assert.equal(env.state.fetchCalls.filter((u) => u === FEED_URL).length, 2)
  } finally {
    await env.close()
  }
})

test('update-info：已是最新版本 → upToDate=true / updateAvailable=false', async () => {
  const env = await fixture({ currentVersion: '0.3.0-rc.2' })
  try {
    const { json } = await call(env.base, '/dsh-encapsulation/main-harness/update-info')
    assert.equal(json.ok, true)
    assert.equal(json.upToDate, true)
    assert.equal(json.updateAvailable, false)
  } finally {
    await env.close()
  }
})

test('update-info：检查失败返回 ok:false + error，不抛 500', async () => {
  const env = await fixture()
  try {
    env.state.feedFail = true
    const { status, json } = await call(env.base, '/dsh-encapsulation/main-harness/update-info')
    assert.equal(status, 200)
    assert.equal(json.ok, false)
    assert.match(json.error, /检查更新失败/)
    assert.equal(json.currentVersion, '0.2.2-rc.5')
  } finally {
    await env.close()
  }
})

test('update：没有 confirm 直接拒绝；有 confirm 时下载 → 校验 → 启动安装向导', async () => {
  const env = await fixture()
  try {
    const rejected = await call(env.base, '/dsh-encapsulation/main-harness/update', {})
    assert.equal(rejected.status, 400)
    assert.equal(rejected.json.ok, false)

    const { status, json } = await call(env.base, '/dsh-encapsulation/main-harness/update', { confirm: true })
    assert.equal(status, 200, JSON.stringify(json))
    assert.equal(json.ok, true)
    assert.equal(json.upToDate, false)
    assert.equal(json.currentVersion, '0.2.2-rc.5')
    assert.equal(json.latestVersion, '0.3.0-rc.2')
    assert.equal(json.launched, true)
    assert.equal(json.bytes, PAYLOAD.length)

    const file = join(env.updatesDir, 'deepseek-harness-0.3.0-rc.2-win-x64.exe')
    assert.equal(json.file, file)
    assert.equal(existsSync(file), true)
    assert.deepEqual(await readFile(file), PAYLOAD)
    assert.equal(existsSync(file + '.part'), false)

    assert.equal(env.state.launched.length, 1)
    assert.equal(env.state.launched[0].file, file)
    assert.equal(env.state.launched[0].options.silent, false, '默认走交互式安装向导')

    const progress = await call(env.base, '/dsh-encapsulation/progress')
    assert.equal(progress.json.progress.phase, 'done')
    assert.equal(progress.json.progress.file, file)
  } finally {
    await env.close()
  }
})

test('update：已是最新版本时不会下载也不会启动安装程序', async () => {
  const env = await fixture({ currentVersion: '0.3.0-rc.2' })
  try {
    const { status, json } = await call(env.base, '/dsh-encapsulation/main-harness/update', { confirm: true })
    assert.equal(status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.upToDate, true)
    assert.equal(env.state.launched.length, 0)
    assert.equal(env.state.fetchCalls.some((u) => u === DOWNLOAD_URL), false, '不应下载安装包')
  } finally {
    await env.close()
  }
})

test('update：silent=true 透传给安装器（自动化测试用 /S）', async () => {
  const env = await fixture()
  try {
    const { status, json } = await call(env.base, '/dsh-encapsulation/main-harness/update', { confirm: true, silent: true })
    assert.equal(status, 200, JSON.stringify(json))
    assert.equal(env.state.launched.length, 1)
    assert.equal(env.state.launched[0].options.silent, true)
    assert.equal(json.silent, true)
  } finally {
    await env.close()
  }
})

test('update：已下载且校验通过的同版本安装包复用，不重复下载', async () => {
  const env = await fixture()
  try {
    const first = await call(env.base, '/dsh-encapsulation/main-harness/update', { confirm: true })
    assert.equal(first.status, 200)
    const downloadsAfterFirst = env.state.fetchCalls.filter((u) => u === DOWNLOAD_URL).length
    assert.equal(downloadsAfterFirst, 1)

    const second = await call(env.base, '/dsh-encapsulation/main-harness/update', { confirm: true })
    assert.equal(second.status, 200, JSON.stringify(second.json))
    assert.equal(second.json.cached, true, '第二次应复用已校验的更新包')
    assert.equal(env.state.fetchCalls.filter((u) => u === DOWNLOAD_URL).length, 1)
    assert.equal(env.state.launched.length, 2)
  } finally {
    await env.close()
  }
})

test('update：启动安装程序前先关闭所有第三方插件，响应带 pluginsGuard', async () => {
  const env = await fixture()
  try {
    const { status, json } = await call(env.base, '/dsh-encapsulation/main-harness/update', { confirm: true })
    assert.equal(status, 200, JSON.stringify(json))
    assert.deepEqual(env.state.order, ['guard', 'launch'], '必须先关插件，再启动安装程序')
    assert.equal(env.state.guardCalls.length, 1)
    assert.equal(json.pluginsGuard.changed, true)
    assert.deepEqual(json.pluginsGuard.bundles, ['some-plugin'])
    assert.deepEqual(json.pluginsGuard.entries, [{ id: 'compat', name: '@local/compat' }])
    assert.equal(json.pluginsGuard.backupFile, '/tmp/fake-update-plugin-guard.json')
    assert.match(json.note, /已自动关闭 2 个第三方插件/)
  } finally {
    await env.close()
  }
})

test('update：关闭插件失败 → 500 且不启动安装程序', async () => {
  const env = await fixture()
  try {
    env.state.guardFail = true
    const { status, json } = await call(env.base, '/dsh-encapsulation/main-harness/update', { confirm: true })
    assert.equal(status, 500)
    assert.equal(json.ok, false)
    assert.match(json.error, /关闭插件失败/)
    assert.equal(env.state.launched.length, 0)
    assert.equal(env.state.order.includes('launch'), false)
  } finally {
    await env.close()
  }
})

test('update：安装程序启动失败 → 自动回滚插件状态并报告', async () => {
  const env = await fixture()
  try {
    env.state.launchFail = true
    const { status, json } = await call(env.base, '/dsh-encapsulation/main-harness/update', { confirm: true })
    assert.equal(status, 500)
    assert.match(json.error, /launch-fail/)
    assert.deepEqual(env.state.order, ['guard', 'launch', 'restore'])
    assert.deepEqual(env.state.restoreCalls, ['/tmp/fake-update-plugin-guard.json'])
    assert.equal(json.pluginsRestored, true)
    assert.match(json.error, /插件状态已回滚/)
  } finally {
    await env.close()
  }
})

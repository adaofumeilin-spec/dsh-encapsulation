import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createRoutes } from '../lib/routes.js'
import { createRuntimeManager } from '../lib/runtime.js'
import { createStore } from '../lib/store.js'
import { createZip } from '../lib/zip.js'

const TAR =
  process.platform === 'win32'
    ? join(process.env['SystemRoot'] || 'C:/Windows', 'System32', 'tar.exe')
    : 'tar'

function run(command, args, cwd) {
  return new Promise((resolveRun, rejectRun) => {
    let output = ''
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout?.on('data', (chunk) => {
      output += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk) => {
      output += chunk.toString('utf8')
    })
    child.once('exit', (code) => (code === 0 ? resolveRun(output) : rejectRun(new Error(output))))
    child.once('error', rejectRun)
  })
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-encapsulation-test-'))
  const savesDir = join(root, 'saves')
  await mkdir(savesDir, { recursive: true })

  // 一份最小存档：定义 + DSH_HOME（含凭据与会话，用来验证默认不被打包）
  const save = {
    version: 1,
    id: 't1',
    name: '测试存档',
    note: 'smoke',
    createdAt: new Date().toISOString(),
    agents: [],
    isolation: { workspace: 't1/workspace', runtimeRoot: 't1/runtime', port: 'auto', shareDaemon: false },
    harness: null,
    providers: [],
  }
  await writeFile(join(savesDir, 't1.dsave.json'), JSON.stringify(save, null, 2) + '\n', 'utf8')
  const home = join(savesDir, 't1', 'dsh-home')
  await mkdir(join(home, 'profiles', 'web'), { recursive: true })
  await mkdir(join(home, 'sessions'), { recursive: true })
  await mkdir(join(home, 'storages', 'session_projcache'), { recursive: true })
  await writeFile(join(home, 'profiles', 'web', 'package.json'), JSON.stringify({ name: 'p' }, null, 2), 'utf8')
  await writeFile(join(home, 'sessions', 'sess-1.json'), '{"secret":"conversation"}', 'utf8')
  await writeFile(join(home, 'storages', 'session_projcache', 'x.json'), '{"cached":true}', 'utf8')
  await writeFile(join(home, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: "sk-should-not-leak"\n', 'utf8')
  await mkdir(join(savesDir, 't1', 'workspace'), { recursive: true })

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
    fetchTimeoutMs: 1000,
  })
  const runtime = createRuntimeManager({ savesDir })
  const created = createRoutes({
    webServer,
    store,
    runtime,
    log: () => undefined,
    marketIndexUrl: 'https://example.invalid/index.json',
    fetchTimeoutMs: 1000,
    fallbackSavesDir: savesDir,
    getPluginManager: () => null,
    profileName: 'web',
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
    savesDir,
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

test('封包：默认不含密钥/会话，导入后按新 id 重写', async () => {
  const env = await fixture()
  try {
    const exported = await call(env.base, '/dsh-encapsulation/pack/export', {
      id: 't1',
      includeRuntime: false,
      includeDeps: false,
      includeSessions: false,
      includeSecrets: false,
    })
    assert.equal(exported.status, 200)
    assert.equal(exported.json.ok, true)

    const extracted = join(env.root, 'extracted')
    await mkdir(extracted, { recursive: true })
    const archive = exported.json.file
    await run(TAR, ['-x', '-f', archive, '-C', extracted])

    const pack = JSON.parse(await readFile(join(extracted, 'pack.json'), 'utf8'))
    assert.equal(pack.format, 'dshpcl.pack/1')
    assert.equal(pack.includes.secrets, false)
    assert.equal(pack.includes.sessions, false)

    await assert.rejects(readFile(join(extracted, 'dsh-home', '.credentials.yaml'), 'utf8'))
    await assert.rejects(readFile(join(extracted, 'dsh-home', 'sessions', 'sess-1.json'), 'utf8'))
    await assert.rejects(readFile(join(extracted, 'dsh-home', 'storages', 'session_projcache', 'x.json'), 'utf8'))
    // 整包不该出现密钥字面量
    assert.equal(await readAll(extracted).then((text) => text.includes('sk-should-not-leak')), false)

    const imported = await call(env.base, '/dsh-encapsulation/pack/import', { path: exported.json.name })
    assert.equal(imported.status, 200, JSON.stringify(imported.json))
    assert.equal(imported.json.ok, true)
    assert.equal(imported.json.id, 't1-2')

    const dsave = JSON.parse(await readFile(join(env.savesDir, 't1-2.dsave.json'), 'utf8'))
    assert.equal(dsave.id, 't1-2')
    assert.equal(dsave.isolation.workspace, 't1-2/workspace')
    assert.equal(dsave.isolation.runtimeRoot, 't1-2/runtime')
    assert.match(dsave.name, /导入/)
  } finally {
    await env.close()
  }
})

test('封包：勾选后才带会话与密钥', async () => {
  const env = await fixture()
  try {
    const exported = await call(env.base, '/dsh-encapsulation/pack/export', {
      id: 't1',
      includeRuntime: false,
      includeDeps: false,
      includeSessions: true,
      includeSecrets: true,
    })
    assert.equal(exported.json.ok, true)

    const extracted = join(env.root, 'extracted2')
    await mkdir(extracted, { recursive: true })
    await run(TAR, ['-x', '-f', exported.json.file, '-C', extracted])

    const credentials = await readFile(join(extracted, 'dsh-home', '.credentials.yaml'), 'utf8')
    assert.match(credentials, /sk-should-not-leak/)
    const session = await readFile(join(extracted, 'dsh-home', 'sessions', 'sess-1.json'), 'utf8')
    assert.match(session, /conversation/)
  } finally {
    await env.close()
  }
})

test('封包：不是封包的 zip 会被明确拒绝', async () => {
  const env = await fixture()
  try {
    const notPack = join(env.savesDir, 'plain.zip')
    // 用真正的 zip（store 模式）造包，而不是 `tar -a`：
    // GNU tar 的 -a 只认 gz/bz2/xz，对 .zip 会写出 POSIX tar（改名的 tar），
    // 在 Linux 上会让这条用例根本没测到「有效 zip 但缺 pack.json」这条路径。
    await writeFile(notPack, createZip([{ name: 'hello.txt', data: Buffer.from('hi') }]))

    const rel = notPack.slice(env.savesDir.length + 1)
    const rejected = await call(env.base, '/dsh-encapsulation/pack/import', { path: rel })
    assert.equal(rejected.status, 400)
    assert.equal(rejected.json.ok, false)
    assert.match(rejected.json.error, /pack\.json/)
  } finally {
    await env.close()
  }
})

test('防止套娃：本插件不能装进存档', async () => {
  const env = await fixture()
  try {
    const blocked = await call(env.base, '/dsh-encapsulation/install', {
      target: 'save',
      saveId: 't1',
      spec: 'dsh-encapsulation@0.2.0',
      name: 'dsh-encapsulation',
    })
    assert.equal(blocked.status, 400)
    assert.equal(blocked.json.ok, false)
    assert.match(blocked.json.error, /套娃/)
  } finally {
    await env.close()
  }
})

async function readAll(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  let text = ''
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) text += await readAll(full)
    else if (/\.(json|yml|yaml|txt|md|js)$/i.test(entry.name)) text += await readFile(full, 'utf8')
  }
  return text
}

test('封包：dataBase64 上传 tar.gz 封包（文件名没有扩展名）也能导入', async () => {
  const env = await fixture()
  try {
    const exported = await call(env.base, '/dsh-encapsulation/pack/export', {
      id: 't1',
      includeRuntime: false,
      includeDeps: false,
      includeSessions: false,
      includeSecrets: false,
    })
    assert.equal(exported.status, 200)
    // 解出导出的包，再用 tar -czf 重压成 tar.gz（等价于 Linux 端导出的 .dsavepack.tar.gz）
    const extracted = join(env.root, 'to-targz')
    await mkdir(extracted, { recursive: true })
    await run(TAR, ['-xf', exported.json.file, '-C', extracted])
    const tgz = join(env.root, 'pack-upload.tar.gz')
    await run(TAR, ['-czf', tgz, '-C', extracted, '.'])
    const buf = await readFile(tgz)

    // 故意给一个不带扩展名的文件名：容器类型必须靠内容魔数判断，不能靠名字
    const imported = await call(env.base, '/dsh-encapsulation/pack/import', {
      dataBase64: buf.toString('base64'),
      fileName: 'pack-upload.bin',
    })
    assert.equal(imported.status, 200, JSON.stringify(imported.json))
    assert.equal(imported.json.ok, true)
    const dsave = JSON.parse(await readFile(join(env.savesDir, imported.json.id + '.dsave.json'), 'utf8'))
    assert.equal(dsave.id, imported.json.id)
  } finally {
    await env.close()
  }
})

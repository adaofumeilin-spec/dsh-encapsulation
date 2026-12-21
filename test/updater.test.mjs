import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  checkForUpdate,
  compareVersions,
  defaultUpdatesDir,
  downloadUpdate,
  installerArgs,
  launchInstaller,
  parseAppUpdateYml,
  parseVersionFeed,
  readFeedConfig,
  resolveFeedUrl,
  updateFileName,
  verifyFileSha512,
} from '../lib/updater.js'

/** 与 2026-12-16 实测的官方 nightly.yml 同形（块标量、单引号、列表）。 */
const REAL_FEED = `version: 0.3.0-rc.2
files:
  - url: >-
      https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.2-win-x64.exe
    size: 312603688
    sha512: >-
      NZ65rWC/sdicOeSLc57jshUH9ELEtakAJBkWCgR9IoEXKX/8ovks6DuJlNZ7UOp+ASKtGMRp5a4mC5FLKUQISw==
path: >-
  https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.2-win-x64.exe
sha512: >-
  NZ65rWC/sdicOeSLc57jshUH9ELEtakAJBkWCgR9IoEXKX/8ovks6DuJlNZ7UOp+ASKtGMRp5a4mC5FLKUQISw==
stagingPercentage: 100
releaseDate: '2026-12-14T07:47:37.226Z'
`

const APP_UPDATE_YML = `provider: generic
url: https://download.deepseek.com/dsh-desk/feeds/win-x64/
channel: nightly
updaterCacheDirName: '@deepseek-aidsh-desktop-updater'
`

function sha512Base64(buffer) {
  return createHash('sha512').update(buffer).digest('base64')
}

test('parseVersionFeed：解析官方 nightly.yml 的折叠块、版本、大小、sha512 与地址', () => {
  const feed = parseVersionFeed(REAL_FEED)
  assert.equal(feed.version, '0.3.0-rc.2')
  assert.equal(feed.size, 312603688)
  assert.equal(
    feed.downloadUrl,
    'https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.2-win-x64.exe',
  )
  assert.ok(feed.sha512.startsWith('NZ65rWC/'))
  assert.equal(feed.sha512.length, 88, 'sha512 base64 是 88 个字符')
  assert.equal(feed.releaseDate, '2026-12-14T07:47:37.226Z')
})

test('parseVersionFeed：没有 files 时退回根级 path / sha512', () => {
  const feed = parseVersionFeed('version: 1.2.3\npath: https://x/y.exe\nsha512: ABC\n')
  assert.equal(feed.version, '1.2.3')
  assert.equal(feed.downloadUrl, 'https://x/y.exe')
  assert.equal(feed.sha512, 'ABC')
})

test('parseAppUpdateYml + readFeedConfig：从 app-update.yml 拼出 nightly.yml 地址', async () => {
  const config = parseAppUpdateYml(APP_UPDATE_YML)
  assert.equal(config.provider, 'generic')
  assert.equal(config.channel, 'nightly')
  assert.equal(config.url, 'https://download.deepseek.com/dsh-desk/feeds/win-x64/')

  const dir = await mkdtemp(join(tmpdir(), 'dsh-feed-'))
  try {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(dir, 'resources'), { recursive: true })
    await writeFile(join(dir, 'resources', 'app-update.yml'), APP_UPDATE_YML, 'utf8')
    const feed = readFeedConfig(dir)
    assert.equal(feed.ok, true)
    assert.equal(feed.feedUrl, 'https://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml')
    assert.equal(feed.channel, 'nightly')
    // 环境变量覆盖优先级最高
    assert.equal(resolveFeedUrl(dir, { DSH_ENCAPSULATION_UPDATE_FEED: 'http://127.0.0.1:1/test.yml' }), 'http://127.0.0.1:1/test.yml')
    assert.equal(resolveFeedUrl(dir, {}), 'https://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('readFeedConfig：目录里没有 app-update.yml 时 ok:false，不抛错', () => {
  assert.equal(readFeedConfig(join(tmpdir(), 'not-exist-' + Date.now())).ok, false)
})

test('compareVersions：按 semver 比较（含 prerelease 数字/字典序）', () => {
  assert.equal(compareVersions('0.2.2-rc.5', '0.3.0-rc.2'), -1)
  assert.equal(compareVersions('0.3.0-rc.2', '0.3.0'), -1)
  assert.equal(compareVersions('0.3.0', '0.3.0-rc.2'), 1)
  assert.equal(compareVersions('0.2.2-rc.5', '0.2.2-rc.5'), 0)
  assert.equal(compareVersions('0.2.2-rc.5', '0.2.2-rc.10'), -1, 'rc.5 比 rc.10 旧（数字比较）')
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0)
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-beta'), -1)
  assert.equal(compareVersions('1.0.0-1', '1.0.0-alpha'), -1, '数字标识符优先级低于字母')
  assert.throws(() => compareVersions('unknown', '0.3.0'))
})

test('checkForUpdate：有新版 → updateAvailable=true / upToDate=false', async () => {
  const seen = []
  const result = await checkForUpdate({
    currentVersion: '0.2.2-rc.5',
    feedUrl: 'https://example.invalid/nightly.yml',
    fetchImpl: async (url) => {
      seen.push(url)
      return new Response(REAL_FEED, { status: 200 })
    },
  })
  assert.equal(seen.length, 1)
  assert.equal(result.ok, true)
  assert.equal(result.currentVersion, '0.2.2-rc.5')
  assert.equal(result.latestVersion, '0.3.0-rc.2')
  assert.equal(result.updateAvailable, true)
  assert.equal(result.upToDate, false)
  assert.equal(result.size, 312603688)
  assert.ok(result.downloadUrl.endsWith('.exe'))
})

test('checkForUpdate：版本相同或比 feed 新 → upToDate=true，不可更新', async () => {
  const fetchImpl = async () => new Response(REAL_FEED, { status: 200 })
  const same = await checkForUpdate({ currentVersion: '0.3.0-rc.2', feedUrl: 'https://x/y.yml', fetchImpl })
  assert.equal(same.ok, true)
  assert.equal(same.updateAvailable, false)
  assert.equal(same.upToDate, true)

  const newer = await checkForUpdate({ currentVersion: '0.3.1', feedUrl: 'https://x/y.yml', fetchImpl })
  assert.equal(newer.upToDate, true)
  assert.equal(newer.updateAvailable, false)
})

test('checkForUpdate：网络失败 / 非 200 / 版本号缺失 → ok:false，不抛异常', async () => {
  const failNet = await checkForUpdate({
    currentVersion: '0.2.2-rc.5',
    feedUrl: 'https://x/y.yml',
    fetchImpl: async () => {
      throw new Error('ENOTFOUND')
    },
  })
  assert.equal(failNet.ok, false)
  assert.match(failNet.error, /检查更新失败/)

  const failHttp = await checkForUpdate({
    currentVersion: '0.2.2-rc.5',
    feedUrl: 'https://x/y.yml',
    fetchImpl: async () => new Response('nope', { status: 404 }),
  })
  assert.equal(failHttp.ok, false)
  assert.match(failHttp.error, /HTTP 404/)

  const noVersion = await checkForUpdate({
    currentVersion: '0.2.2-rc.5',
    feedUrl: 'https://x/y.yml',
    fetchImpl: async () => new Response('<html>not a feed</html>', { status: 200 }),
  })
  assert.equal(noVersion.ok, false)
  assert.match(noVersion.error, /版本号/)

  const unknownCurrent = await checkForUpdate({
    currentVersion: 'unknown',
    feedUrl: 'https://x/y.yml',
    fetchImpl: async () => new Response(REAL_FEED, { status: 200 }),
  })
  assert.equal(unknownCurrent.ok, false)
})

test('downloadUpdate：下载成功、sha512/size 匹配、进度回调有效、.part 改名为最终文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-update-dl-'))
  try {
    const payload = Buffer.from('fake-installer-payload-'.repeat(5000))
    const expected = sha512Base64(payload)
    const dest = join(dir, 'deepseek-harness-0.3.0-rc.2-win-x64.exe')
    const progress = []
    const result = await downloadUpdate({
      url: 'https://example.invalid/deepseek-harness-0.3.0-rc.2-win-x64.exe',
      destFile: dest,
      expectedSha512: expected,
      expectedSize: payload.length,
      fetchImpl: async () =>
        new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.length) },
        }),
      onProgress: (p) => progress.push(p),
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.bytes, payload.length)
    assert.equal(result.sha512, expected)
    assert.equal(existsSync(dest), true)
    assert.equal(existsSync(dest + '.part'), false, '.part 应被改名掉')
    assert.deepEqual(await readFile(dest), payload)
    assert.ok(progress.length >= 1)
    assert.equal(progress[progress.length - 1].bytes, payload.length)
    assert.equal(progress[progress.length - 1].total, payload.length)
    assert.equal(await verifyFileSha512(dest, expected), true)
    assert.equal(await verifyFileSha512(dest, 'wrong'), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('downloadUpdate：sha512 不匹配或大小不符 → 删除 .part、不留最终文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-update-bad-'))
  try {
    const payload = Buffer.from('tampered')
    const badHash = await downloadUpdate({
      url: 'https://example.invalid/a.exe',
      destFile: join(dir, 'a.exe'),
      expectedSha512: sha512Base64(Buffer.from('something-else')),
      fetchImpl: async () => new Response(payload, { status: 200 }),
    })
    assert.equal(badHash.ok, false)
    assert.match(badHash.error, /校验失败/)
    assert.equal(existsSync(join(dir, 'a.exe')), false)
    assert.equal(existsSync(join(dir, 'a.exe.part')), false)

    const badSize = await downloadUpdate({
      url: 'https://example.invalid/b.exe',
      destFile: join(dir, 'b.exe'),
      expectedSize: payload.length + 10,
      expectedSha512: sha512Base64(payload),
      fetchImpl: async () => new Response(payload, { status: 200 }),
    })
    assert.equal(badSize.ok, false)
    assert.match(badSize.error, /大小不符/)
    assert.equal(existsSync(join(dir, 'b.exe')), false)
    assert.equal(existsSync(join(dir, 'b.exe.part')), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('updateFileName：只取 basename、过滤非法字符、非 exe 时补官方名字', () => {
  assert.equal(
    updateFileName('https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.2-win-x64.exe', '0.3.0-rc.2'),
    'deepseek-harness-0.3.0-rc.2-win-x64.exe',
  )
  assert.equal(updateFileName('https://x/../../evil.exe?x=1', '1.0.0'), 'evil.exe')
  assert.equal(updateFileName('https://x/blob', '1.2.3'), 'deepseek-harness-1.2.3-win-x64.exe')
  assert.ok(!updateFileName('https://x/a..b.exe').includes('..'))
})

test('installerArgs：默认交互式向导；silent 时走 NSIS /S', () => {
  assert.deepEqual(installerArgs(), [])
  assert.deepEqual(installerArgs({ silent: true }), ['/S'])
})

test('launchInstaller：非 Windows 或文件不存在时拒绝；Windows 时用 cmd start 启动并 unref', async () => {
  const nonWin = launchInstaller('C:/x.exe', { platform: 'linux' })
  assert.equal(nonWin.ok, false)
  assert.match(nonWin.error, /只支持 Windows/)

  const missing = launchInstaller(join(tmpdir(), 'nope-' + Date.now() + '.exe'), { platform: 'win32' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /找不到更新程序/)

  const dir = await mkdtemp(join(tmpdir(), 'dsh-update-launch-'))
  try {
    const exe = join(dir, 'installer.exe')
    await writeFile(exe, 'MZ fake', 'utf8')
    const calls = []
    const fakeSpawn = (command, args, options) => {
      calls.push({ command, args, options })
      return { pid: 4242, on: () => {}, unref: () => {} }
    }
    const result = launchInstaller(exe, { platform: 'win32', spawnImpl: fakeSpawn })
    assert.equal(result.ok, true)
    assert.equal(result.pid, 4242)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].command, 'cmd.exe')
    assert.deepEqual(calls[0].args, ['/c', 'start', '', exe])
    assert.equal(calls[0].options.detached, true)
    assert.equal(calls[0].options.stdio, 'ignore')

    const silent = launchInstaller(exe, { platform: 'win32', spawnImpl: fakeSpawn, silent: true })
    assert.equal(silent.ok, true)
    assert.deepEqual(calls[1].args, ['/c', 'start', '', exe, '/S'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('defaultUpdatesDir：落在 ~/.dsh/data/dsh-encapsulation/updates', () => {
  assert.ok(defaultUpdatesDir('C:/Users/demo').replace(/\\/g, '/').endsWith('.dsh/data/dsh-encapsulation/updates'))
})

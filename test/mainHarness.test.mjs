import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  detectMainHarness,
  listDataPlugins,
  mainHarnessDetail,
  mainHarnessRow,
  readAsarJson,
  readMainHarnessPlugins,
} from '../lib/mainHarness.js'

/** 一份假的探测结果，用来锁住"虚拟存档行"的契约（不依赖本机真的装了 DSH）。 */
const FAKE_INFO = {
  ok: true,
  exe: 'D:/dsh-home/DeepSeek Harness.exe',
  installDir: 'D:/dsh-home',
  asar: 'D:/dsh-home/resources/app.asar',
  product: '@deepseek-ai/dsh-desktop',
  version: '0.2.2-rc.5',
  runtime: null,
}

test('readMainHarnessPlugins：从 profile 的 dependencies 里挑出第三方插件', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-profile-'))
  try {
    const dir = join(home, '.dsh', 'profiles', 'demo')
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'demo',
        dependencies: {
          '@deepseek-ai/dsh-base': '0.2.2-rc.5', // 内核包，应被排除
          '@deepseek-ai/dsh': '0.2.2-rc.5', // 内核包，应被排除
          'dsh-encapsulation': 'link:./x', // 认 profile 用的锚点
          'some-third-party': '^1.0.0',
          '@local/another': 'link:./y',
        },
      }),
      'utf8',
    )

    const result = readMainHarnessPlugins(home)
    assert.equal(result.profile, 'demo')
    assert.equal(result.total, 3, '内核包不算插件，其余三个都算')
    const ids = result.plugins.map((p) => p.name).sort()
    assert.deepEqual(ids, ['@local/another', 'dsh-encapsulation', 'some-third-party'])
    assert.ok(result.plugins.every((p) => p.enabled === true))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('readMainHarnessPlugins：找不到装了本插件的 profile 时返回空集而不是抛错', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-profile-empty-'))
  try {
    const result = readMainHarnessPlugins(home)
    assert.equal(result.total, 0)
    assert.equal(result.profile, null)
    assert.deepEqual(result.plugins, [])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('listDataPlugins：列出 data/ 下的插件目录并按体积降序，忽略散文件', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-data-'))
  try {
    const dataDir = join(home, '.dsh', 'data')
    await mkdir(join(dataDir, 'small-plug'), { recursive: true })
    await writeFile(join(dataDir, 'small-plug', 'a.json'), 'x'.repeat(100), 'utf8')
    await mkdir(join(dataDir, 'big-plug'), { recursive: true })
    await writeFile(join(dataDir, 'big-plug', 'b.json'), 'x'.repeat(5000), 'utf8')
    // 散文件不是插件数据，应被忽略
    await writeFile(join(dataDir, 'loose.txt'), 'x', 'utf8')

    const list = listDataPlugins(home)
    assert.equal(list.length, 2, '只统计目录，散文件不算')
    assert.equal(list[0].name, 'big-plug', '按体积降序')
    assert.ok(list[0].bytes >= 5000)
    assert.ok(list[1].bytes >= 100)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('listDataPlugins：没有 data 目录时返回空数组而不是抛错', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-data-empty-'))
  try {
    assert.deepEqual(listDataPlugins(home), [])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('主 Harness 行：标记为 main / readonly，能力只有 refresh / pack / update', () => {
  const row = mainHarnessRow(FAKE_INFO)
  assert.equal(row.id, '__main__')
  assert.equal(row.kind, 'main')
  assert.equal(row.readonly, true)
  assert.deepEqual(row.capabilities, ['refresh', 'pack', 'update'], '不能有启动/改名/删除这些能力')
  assert.equal(row.harness, '@deepseek-ai/dsh-desktop@0.2.2-rc.5')
  assert.equal(row.runtime.status, 'running', '它就是当前正在跑的这个进程')
  assert.equal(row.file, null, '没有存档文件')
})

test('主 Harness 详情：带上安装目录与 mainHarness 段，够界面临时渲染', () => {
  const detail = mainHarnessDetail(FAKE_INFO)
  assert.equal(detail.mainHarness.installDir, 'D:/dsh-home')
  assert.equal(detail.mainHarness.version, '0.2.2-rc.5')
  assert.ok(detail.isolation, '/save 的返回里界面会读 isolation')
  assert.ok(Array.isArray(detail.checks))
})

test('主 Harness：非 Windows 直接拒绝并给出原因', () => {
  const result = detectMainHarness('linux', '/usr/bin/dsh')
  assert.equal(result.ok, false)
  assert.match(result.reason, /只支持 Windows/)
})

test('主 Harness：找不到 resources/app.asar 时拒绝（非 Electron 打包版）', () => {
  const result = detectMainHarness('win32', 'C:/Windows/System32/notepad.exe')
  assert.equal(result.ok, false)
  assert.match(result.reason, /app\.asar/)
})

test('主 Harness：真实 Electron 布局下能识别出安装目录与版本', () => {
  // 用本机真实安装验证；没有装 DSH 的环境跳过，避免 CI 上误报。
  const result = detectMainHarness('win32', 'D:/dsh-home/DeepSeek Harness.exe')
  if (!result.ok) {
    assert.match(String(result.reason), /app\.asar/, '失败时必须是"找不到 asar"这一类原因')
    return
  }
  assert.equal(result.installDir.replace(/\\/g, '/'), 'D:/dsh-home')
  assert.match(result.version, /^\d+\.\d+\.\d+/, '版本号应形如 0.2.2-rc.5')
  assert.equal(result.product, '@deepseek-ai/dsh-desktop')
})

test('readAsarJson：文件不存在或不是 asar 时返回 null 而不是抛错', async () => {
  assert.equal(readAsarJson(join(tmpdir(), 'definitely-not-here.asar'), ['package.json']), null)

  const dir = await mkdtemp(join(tmpdir(), 'dsh-asar-'))
  try {
    const fake = join(dir, 'fake.asar')
    await writeFile(fake, Buffer.from('this is not an asar archive at all'))
    assert.equal(readAsarJson(fake, ['package.json']), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

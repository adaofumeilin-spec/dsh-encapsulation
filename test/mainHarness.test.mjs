import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { detectMainHarness, mainHarnessDetail, mainHarnessRow, readAsarJson } from '../lib/mainHarness.js'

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

test('主 Harness 行：标记为 main / readonly，且只给 refresh 与 pack 两个能力', () => {
  const row = mainHarnessRow(FAKE_INFO)
  assert.equal(row.id, '__main__')
  assert.equal(row.kind, 'main')
  assert.equal(row.readonly, true)
  assert.deepEqual(row.capabilities, ['refresh', 'pack'], '不能有启动/改名/删除这些能力')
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

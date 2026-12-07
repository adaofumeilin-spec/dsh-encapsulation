import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { detectMainHarness, readAsarJson } from '../lib/mainHarness.js'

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

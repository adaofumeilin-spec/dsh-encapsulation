import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ensureDir, resolveExportDir } from '../lib/routes.js'

const isWindows = process.platform === 'win32'

/**
 * 导出目录解析：用户填了就用用户的，没填就用默认。
 * 重点是别把合法目标误判成非法——曾经因为用 `resolve(dir,'..') === dir`
 * 判穿越，把磁盘根目录（E:\）当成非法，用户填 E:\ 直接被拒。
 *
 * 路径类用例按平台取各自的写法：Windows 盘符路径在 Linux 上不是绝对路径，
 * POSIX 的 /etc 在 Windows 上也不是系统目录。
 */
test('导出目录：留空走默认，且标记为非自定义', () => {
  const result = resolveExportDir('', 'D:/saves/exports')
  assert.equal(result.dir, 'D:/saves/exports')
  assert.equal(result.custom, false)
  assert.equal(result.error, undefined)
})

test('导出目录：磁盘根目录是合法目标（这里曾经误判过）', () => {
  const roots = isWindows ? ['E:\\', 'F:\\', 'D:\\'] : ['/', '/mnt', '/tmp']
  for (const raw of roots) {
    const result = resolveExportDir(raw, 'fallback')
    assert.equal(result.error, undefined, raw + ' 不应被拒绝')
    assert.equal(result.custom, true)
    assert.ok(result.dir.length >= 1)
  }
})

test('导出目录：普通绝对路径通过', () => {
  const raw = isWindows ? 'D:\\data\\packs' : '/tmp/data/packs'
  const result = resolveExportDir(raw, 'fallback')
  assert.equal(result.error, undefined)
  assert.equal(result.custom, true)
  assert.ok(result.dir.endsWith('packs'))
})

test('导出目录：相对路径拒绝并提示正确写法', () => {
  const result = resolveExportDir('相对/abc', 'fallback')
  assert.ok(result.error, '应当返回错误')
  assert.match(result.error, /绝对路径/)
})

test('导出目录：系统目录拒绝', () => {
  const blocked = isWindows
    ? ['C:\\Windows', 'C:\\Windows\\System32', 'C:\\Program Files\\x', 'C:\\ProgramData']
    : ['/etc', '/usr/bin', '/boot', '/var/log', '/proc']
  for (const raw of blocked) {
    const result = resolveExportDir(raw, 'fallback')
    assert.ok(result.error, raw + ' 应当被拒绝')
    assert.match(result.error, /系统目录/)
  }
})

test('导出目录：中文/英文别名解析到用户主目录', () => {
  const cases = [
    ['桌面', 'Desktop'],
    ['Desktop', 'Desktop'],
    ['desktop', 'Desktop'],
    ['下载', 'Downloads'],
    ['文档', 'Documents'],
    ['图片', 'Pictures'],
  ]
  for (const [input, folder] of cases) {
    const result = resolveExportDir(input, 'fallback')
    assert.equal(result.error, undefined, input + ' 应被解析成路径而不是报错')
    assert.equal(result.custom, true)
    assert.ok(
      result.dir.toLowerCase().endsWith(folder.toLowerCase()),
      input + ' 应落到 ' + folder + '，实际：' + result.dir,
    )
  }
})

test('导出目录：真正的相对路径仍然拒绝，并提示可以用别名', () => {
  const result = resolveExportDir('我的备份', 'fallback')
  assert.ok(result.error, '应拒绝')
  assert.match(result.error, /桌面|下载|文档/, '提示里应告诉用户可以用常见目录名')
})

test('ensureDir：对已存在的磁盘根目录不抛错（这里曾经 EPERM）', async () => {
  // Windows 上对已存在的盘根调 mkdir(recursive) 会 EPERM；ensureDir 先判存在性来避开
  const roots = isWindows ? ['C:\\'] : ['/']
  for (const root of roots) {
    if (!existsSync(root)) continue
    await assert.doesNotReject(() => ensureDir(root), '对已存在的根目录不应抛错')
  }
})

test('ensureDir：不存在时创建，已存在时静默返回', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-ensuredir-'))
  try {
    const nested = join(base, 'a', 'b', 'c')
    await ensureDir(nested)
    assert.ok(existsSync(nested), '应被创建')
    // 再调一次不应抛错
    await assert.doesNotReject(() => ensureDir(nested))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

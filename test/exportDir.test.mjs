import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveExportDir } from '../lib/routes.js'

/**
 * 导出目录解析：用户填了就用用户的，没填就用默认。
 * 重点是别把合法目标误判成非法——曾经因为用 `resolve(dir,'..') === dir`
 * 判穿越，把磁盘根目录（E:\）当成非法，用户填 E:\ 直接被拒。
 */
test('导出目录：留空走默认，且标记为非自定义', () => {
  const result = resolveExportDir('', 'D:/saves/exports')
  assert.equal(result.dir, 'D:/saves/exports')
  assert.equal(result.custom, false)
  assert.equal(result.error, undefined)
})

test('导出目录：磁盘根目录是合法目标（这里曾经误判过）', () => {
  for (const raw of ['E:\\', 'F:\\', 'D:\\']) {
    const result = resolveExportDir(raw, 'fallback')
    assert.equal(result.error, undefined, raw + ' 不应被拒绝')
    assert.equal(result.custom, true)
    assert.ok(result.dir.length >= 2)
  }
})

test('导出目录：普通绝对路径通过', () => {
  const result = resolveExportDir('D:\\data\\packs', 'fallback')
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
  const blocked = ['C:\\Windows', 'C:\\Windows\\System32', 'C:\\Program Files\\x', 'C:\\ProgramData']
  for (const raw of blocked) {
    const result = resolveExportDir(raw, 'fallback')
    assert.ok(result.error, raw + ' 应当被拒绝')
    assert.match(result.error, /系统目录/)
  }
})

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { checkZipComplete } from '../lib/routes.js'
import { createZip } from '../lib/zip.js'

/**
 * 事故现场：用户收到别人的主 Harness 备份，554 MB，导入时报
 * `ZIP decompression failed (-5): Unknown error` —— bsdtar 的解压错误对用户毫无信息量。
 * 实际原因是微信传大文件被截断：zip 的中央目录在末尾，末尾没有 EOCD 就等于没传完。
 *
 * 这两个用例锁住"截断能被识别"和"完整不会被误判"。
 */

async function writeZip(entries) {
  const base = await mkdtemp(join(tmpdir(), 'dsh-zipcheck-'))
  const out = join(base, 'pack.zip')
  await writeFile(out, createZip(entries.map(([name, data]) => ({ name, data: Buffer.from(data) }))))
  return { base, out }
}

test('checkZipComplete：完整 zip 判定通过', async () => {
  const { base, out } = await writeZip([
    ['a.txt', 'hello'],
    ['dir/b.txt', 'world'],
  ])
  try {
    const result = await checkZipComplete(out)
    assert.equal(result.ok, true)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('checkZipComplete：被截断的 zip 必须判失败（事故现场）', async () => {
  const { base, out } = await writeZip([
    ['big.bin', 'x'.repeat(100000)],
    ['other.txt', 'y'],
  ])
  try {
    const full = await readFile(out)
    // 砍掉尾部 200 字节——中央目录和 EOCD 都在尾部，这一刀正好模拟传输截断
    const truncated = join(base, 'truncated.zip')
    await writeFile(truncated, full.subarray(0, full.length - 200))

    const result = await checkZipComplete(truncated)
    assert.equal(result.ok, false, '截断的 zip 必须被判为不完整')
    assert.ok(result.sizeBytes > 0, '应带上实际字节数，好让用户核对')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('checkZipComplete：文件不存在时放行（交给后续步骤报错）', async () => {
  const result = await checkZipComplete(join(tmpdir(), 'definitely-not-here-' + Date.now() + '.zip'))
  assert.equal(result.ok, true, '读不了就放行，不在这里误报')
})

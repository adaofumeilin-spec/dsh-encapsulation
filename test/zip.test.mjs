import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createZip, extractZip } from '../lib/zip.js'

/** 每个用例一个独立临时目录，结束后清掉。 */
async function withTmp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-zip-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('zip：store 模式能解出目录结构与内容', async () => {
  await withTmp(async (dir) => {
    const zipPath = join(dir, 'a.zip')
    await writeFile(
      zipPath,
      createZip([
        { name: 'pack.json', data: Buffer.from('{"format":"dsh-encapsulation.pack/1"}') },
        { name: 'sub/', data: Buffer.alloc(0) },
        { name: 'sub/b.txt', data: Buffer.from('hello') },
      ]),
    )

    const out = join(dir, 'out')
    const count = await extractZip(zipPath, out)

    assert.equal(count, 2, '两个文件条目（目录条目不计）')
    assert.equal(
      await readFile(join(out, 'pack.json'), 'utf8'),
      '{"format":"dsh-encapsulation.pack/1"}',
    )
    assert.equal(await readFile(join(out, 'sub', 'b.txt'), 'utf8'), 'hello')
  })
})

test('zip：deflate 模式能正确解压（真实封包就是这种）', async () => {
  await withTmp(async (dir) => {
    // 用重复内容让 deflate 真的产生压缩，避免内容太短退化成 store
    const payload = 'dsh-encapsulation '.repeat(200)
    const zipPath = join(dir, 'd.zip')
    await writeFile(zipPath, createZip([{ name: 'pack.json', data: Buffer.from(payload) }], { deflate: true }))

    const raw = await readFile(zipPath)
    assert.ok(raw.length < Buffer.byteLength(payload), 'deflate 应显著小于原文')

    const out = join(dir, 'out')
    const count = await extractZip(zipPath, out)
    assert.equal(count, 1)
    assert.equal(await readFile(join(out, 'pack.json'), 'utf8'), payload)
  })
})

test('zip：拒绝路径穿越条目', async () => {
  await withTmp(async (dir) => {
    const zipPath = join(dir, 'evil.zip')
    await writeFile(zipPath, createZip([{ name: '../../escape.txt', data: Buffer.from('x') }]))

    const out = join(dir, 'out')
    await assert.rejects(() => extractZip(zipPath, out), /越界/)
  })
})

test('zip：非 zip 内容给出明确错误而不是静默成功', async () => {
  await withTmp(async (dir) => {
    const fake = join(dir, 'fake.zip')
    await writeFile(fake, Buffer.from('this is definitely not a zip file'))

    await assert.rejects(() => extractZip(fake, join(dir, 'out')), /不是有效的 zip/)
  })
})

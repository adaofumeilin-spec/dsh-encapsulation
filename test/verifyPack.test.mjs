import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { verifyPack } from '../lib/mainHarness.js'
import { createZip } from '../lib/zip.js'

/**
 * 门检的存在意义：曾经有版本因为排除规则误伤，只把 resources/app.asar 打进包，
 * 漏掉同级的 app.asar.unpacked（259 MB / 1666 文件）与 runtime（271 MB），
 * 用户在新机器双击直接崩（koffi ENOENT）。
 * 下面两条把那个事故现场和"打完整了"两种情况都钉住。
 */

async function makeZip(entries) {
  const base = await mkdtemp(join(tmpdir(), 'dsh-verify-'))
  const out = join(base, 'pack.zip')
  // createZip 返回 Buffer，由调用方决定写哪
  const buf = createZip(
    entries.map(([name, content]) => ({ name, data: Buffer.from(content || '') })),
  )
  await writeFile(out, buf)
  return { base, out }
}

test('verifyPack：只有 app.asar 的残缺包必须判失败（事故现场）', async () => {
  const { base, out } = await makeZip([
    ['dsh-home/resources/app.asar', 'fake asar'],
  ])
  try {
    const result = await verifyPack(out, 'dsh-home')
    assert.equal(result.ok, false, '缺 unpacked 和 runtime 时必须判失败')
    assert.ok(result.missing.includes('resources/app.asar.unpacked/'), '应报缺 app.asar.unpacked')
    assert.ok(result.missing.includes('resources/runtime/'), '应报缺 resources/runtime')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('verifyPack：unpacked 一条都没有时必须判失败（曾经 0 条反而放行）', async () => {
  const { base, out } = await makeZip([
    ['dsh-home/resources/app.asar', 'fake asar'],
    ['dsh-home/resources/runtime/', ''],
    // 故意不给任何 unpacked 条目 —— 这是最坏情形，绝不能放行
  ])
  try {
    const result = await verifyPack(out, 'dsh-home', 1666)
    assert.equal(result.ok, false, 'unpacked 0 条必须失败（旧代码 unpackedInPack > 0 才判，0 时静默通过）')
    assert.equal(result.unpackedEntries, 0)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('verifyPack：给了基准就按 90% 卡，漏一半要判失败', async () => {
  const entries = [
    ['dsh-home/resources/app.asar', 'fake asar'],
    ['dsh-home/resources/runtime/', ''],
  ]
  // 只有 500 条，基准 1666 → 低于 90% 门槛
  for (let i = 0; i < 500; i += 1) {
    entries.push(['dsh-home/resources/app.asar.unpacked/dsh/f' + i + '.js', 'x'])
  }
  const { base, out } = await makeZip(entries)
  try {
    const result = await verifyPack(out, 'dsh-home', 1666)
    assert.equal(result.ok, false, '500/1666 应判失败')
    assert.match(result.reason || '', /源目录有 1666/)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('verifyPack：三大骨架齐、unpacked 条目充足时通过', async () => {
  const entries = [
    ['dsh-home/resources/app.asar', 'fake asar'],
    ['dsh-home/resources/runtime/', ''],
  ]
  // unpacked 塞够 1000 条以上，避免触发"条目过少"的告警分支
  for (let i = 0; i < 1100; i += 1) {
    entries.push(['dsh-home/resources/app.asar.unpacked/dsh/node_modules/p' + (i % 5) + '/f' + i + '.js', 'x'])
  }
  const { base, out } = await makeZip(entries)
  try {
    const result = await verifyPack(out, 'dsh-home')
    assert.equal(result.ok, true, '完整包应通过：' + (result.reason || ''))
    assert.equal(result.missing.length, 0)
    assert.ok(result.unpackedEntries > 1000)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('verifyPack：骨架齐但 unpacked 条目严重偏少时仍判失败', async () => {
  const { base, out } = await makeZip([
    ['dsh-home/resources/app.asar', 'fake asar'],
    ['dsh-home/resources/app.asar.unpacked/dsh/node_modules/koffi/package.json', '{}'],
    ['dsh-home/resources/runtime/', ''],
  ])
  try {
    const result = await verifyPack(out, 'dsh-home')
    assert.equal(result.ok, false, 'unpacked 只有 1 条应被判失败')
    assert.match(result.reason || '', /偏少|1666/)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

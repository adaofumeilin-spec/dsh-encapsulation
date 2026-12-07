import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { findBrokenLinks } from '../lib/mainHarness.js'

/**
 * 断链扫描的存在意义：pnpm 会给依赖做 symlink，如果链接目标是本地 link:
 * （打包机上那个目录后来被删了），bsdtar 遇到会 Cannot stat 然后整个打包失败。
 * 断链的插件本来就没实体，按名字排除掉才能让其余内容照常打包。
 */
test('findBrokenLinks：能找出断链并忽略正常项', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-broken-'))
  try {
    const nm = join(base, 'node_modules')
    await mkdir(nm, { recursive: true })

    // 正常目录
    await mkdir(join(nm, 'real-dir'), { recursive: true })
    await writeFile(join(nm, 'real-file.js'), 'x', 'utf8')

    // 正常链接（指向存在的目标）
    await mkdir(join(base, 'target'), { recursive: true })
    await symlink(join(base, 'target'), join(nm, 'good-link'), 'junction').catch(async () => {
      await symlink(join(base, 'target'), join(nm, 'good-link'))
    })

    // 断链（指向不存在的目标）
    await symlink(join(base, 'does-not-exist'), join(nm, 'broken-link'), 'junction').catch(async () => {
      await symlink(join(base, 'does-not-exist'), join(nm, 'broken-link'))
    })

    const broken = findBrokenLinks(nm)
    assert.ok(broken.includes('broken-link'), '应当找出断链')
    assert.ok(!broken.includes('good-link'), '正常链接不算断链')
    assert.ok(!broken.includes('real-dir'), '普通目录不算')
    assert.ok(!broken.includes('real-file.js'), '普通文件不算')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('findBrokenLinks：目录不存在时返回空数组而不是抛错', () => {
  const broken = findBrokenLinks('D:/this/path/does/not/exist/at/all')
  assert.deepEqual(broken, [])
})

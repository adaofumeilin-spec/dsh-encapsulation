import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  appendDisableBlock,
  buildDisableBlock,
  disableAllPlugins,
  isOfficialName,
  partitionBundles,
  restorePlugins,
  scanPatchText,
} from '../lib/pluginGuard.js'

/** 与本机 desktop profile 同形的 fixture：官方 bundle + 第三方 bundle + 含 insert 的 patch 文件。 */
const PATCH_TEXT = `# user patch layer
- id: ui-theme
  name: "@deepseek-ai/dsh-client-ui-theme"
  config:
    preference: light
- id: dsh-context
  name: dsh-context
  config:
    defaultOverviewRange: all

- insert:
    - id: dsh-purge
      name: dsh-purge
      inject: [ systemPrompt, tools ]
      config:
        enabled: true
- id: dsh-encapsulation
  name: "dsh-encapsulation"
  config:
    savesDir: 'D:/x'
  disabled: false

- insert:
    - id: comfyui-experience
      name: "@local/dsh-comfyui-experience"
      inject: [ tools, systemPrompt ]

# 已手动禁用的官方条目不能被误判为第三方
- id: dsh-some-official
  name: "@deepseek-ai/dsh-something"
  disabled: true
`

function manifestWith(profile, bundles, deps = {}) {
  return JSON.stringify(
    {
      name: 'dsh-profile-' + profile,
      private: true,
      dependencies: {
        'dsh-encapsulation': 'link:./encap',
        ...deps,
      },
      dsh: { profile: { bundles } },
    },
    null,
    2,
  ) + '\n'
}

async function makeProfile({
  bundles = [
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    'dsh-context',
    'dsh-comfyui-plus',
    '@local/dsh-thinking-zh',
    'dsh-encapsulation',
  ],
  patch = PATCH_TEXT,
  withEncapsulationDep = true,
} = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-guard-'))
  const dir = join(home, '.dsh', 'profiles', 'desktop')
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'package.json'),
    manifestWith('desktop', bundles, withEncapsulationDep ? {} : {}),
    'utf8',
  )
  if (!withEncapsulationDep) {
    const pkgFile = join(dir, 'package.json')
    const pkg = JSON.parse(await readFile(pkgFile, 'utf8'))
    delete pkg.dependencies['dsh-encapsulation']
    await writeFile(pkgFile, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
  }
  if (patch !== null) await writeFile(join(dir, 'cordis.patch.yml'), patch, 'utf8')
  return { home, dir }
}

test('isOfficialName / partitionBundles：@deepseek-ai/* 官方保留，其余都算第三方', () => {
  assert.equal(isOfficialName('@deepseek-ai/dsh-base'), true)
  assert.equal(isOfficialName('@local/dsh-thinking-zh'), false)
  assert.equal(isOfficialName('dsh-context'), false)
  assert.equal(isOfficialName(''), false)

  const { kept, removed } = partitionBundles([
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    'dsh-context',
    '@local/x',
    '',
    null,
  ])
  assert.deepEqual(kept, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
  assert.deepEqual(removed, ['dsh-context', '@local/x'])
})

test('scanPatchText：找出顶层 override 与 insert 子项里的第三方条目，忽略官方条目与注释', () => {
  const scanned = scanPatchText(PATCH_TEXT)
  const thirdParty = scanned.entries.filter((e) => !isOfficialName(e.name))
  const ids = thirdParty.map((e) => e.id).sort()
  assert.deepEqual(ids, ['comfyui-experience', 'dsh-context', 'dsh-encapsulation', 'dsh-purge'])
  assert.ok(scanned.entries.some((e) => e.id === 'ui-theme' && e.name === '@deepseek-ai/dsh-client-ui-theme'))
  assert.ok(scanned.disabledIds.includes('dsh-some-official'), '已手动 disabled 的官方条目被记录，但不会被当第三方')
})

test('scanPatchText：覆盖条目里 config 内部的 name 字段不参与识别（只看同层字段）', () => {
  const text = `- id: third-x
  name: third-x
  config:
    name: nested-name-should-not-win
    children:
      - id: child-in-config
        name: child-in-config
`
  const scanned = scanPatchText(text)
  assert.equal(scanned.entries.length, 1)
  assert.deepEqual(scanned.entries[0], { id: 'third-x', name: 'third-x' })
})

test('buildDisableBlock + appendDisableBlock：引号包裹 @local / 特殊字符，空序列 [] 被正确处理', () => {
  const block = buildDisableBlock([
    { id: 'compat', name: '@local/compat' },
    { id: 'dsh-context', name: 'dsh-context' },
  ])
  assert.match(block, /- id: "compat"/)
  assert.match(block, /  name: "@local\/compat"/)
  assert.match(block, /  disabled: true/)

  const merged = appendDisableBlock('[]\n', block)
  assert.ok(!merged.trimStart().startsWith('[]'), '空序列 [] 必须被去掉，否则不是合法 YAML')
  assert.match(merged, /- id: "compat"/)

  const empty = appendDisableBlock('[]\n', '')
  assert.equal(empty, '[]\n', '没有要追加的条目时原样返回')
})

test('disableAllPlugins：关闭所有第三方 bundle 与 patch 条目，官方 bundle 保留，写备份', async () => {
  const { home, dir } = await makeProfile()
  try {
    const result = await disableAllPlugins({ home })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.changed, true)
    assert.equal(result.profile, 'desktop')
    assert.deepEqual(result.bundlesDisabled.sort(), ['@local/dsh-thinking-zh', 'dsh-comfyui-plus', 'dsh-context', 'dsh-encapsulation'])
    assert.deepEqual(result.keptBundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    assert.deepEqual(
      result.entriesDisabled.map((e) => e.id).sort(),
      ['comfyui-experience', 'dsh-context', 'dsh-encapsulation', 'dsh-purge'],
    )

    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    assert.equal(pkg.dependencies['dsh-encapsulation'], 'link:./encap', 'dependencies 保留：只是关闭，不是卸载')

    const patchAfter = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    assert.ok(patchAfter.startsWith('# user patch layer'), '原注释与原有内容保留')
    assert.ok(patchAfter.includes('- id: dsh-context\n  name: dsh-context\n  config:'), '原条目原样保留')
    const appended = patchAfter.slice(PATCH_TEXT.length)
    assert.match(appended, /- id: "dsh-context"\n  name: "dsh-context"\n  disabled: true/)
    assert.match(appended, /- id: "dsh-encapsulation"\n  name: "dsh-encapsulation"\n  disabled: true/)
    assert.match(appended, /- id: "dsh-purge"\n  name: "dsh-purge"\n  disabled: true/)
    assert.match(appended, /- id: "comfyui-experience"\n  name: "@local\/dsh-comfyui-experience"\n  disabled: true/)
    assert.ok(!appended.includes('@deepseek-ai'), '官方条目不能出现在 disable 块里')
    assert.ok(!appended.includes('ui-theme'), '官方 ui-theme 不能被关闭')

    // 备份文件包含原文与禁用清单
    const backup = JSON.parse(await readFile(result.backupFile, 'utf8'))
    assert.equal(backup.profile, 'desktop')
    assert.equal(backup.patchBefore, PATCH_TEXT)
    assert.ok(backup.packageBefore.includes('dsh-context'))
    assert.deepEqual(backup.bundlesDisabled.sort(), ['@local/dsh-thinking-zh', 'dsh-comfyui-plus', 'dsh-context', 'dsh-encapsulation'])

    // scanPatchText 也能识别出新追加的 disabled 覆盖
    const rescanned = scanPatchText(patchAfter)
    for (const id of ['dsh-context', 'dsh-encapsulation', 'dsh-purge', 'comfyui-experience']) {
      assert.ok(rescanned.disabledIds.includes(id), id + ' 应被识别为已禁用')
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('disableAllPlugins 幂等：第二次调用不再改文件、不重复追加', async () => {
  const { home, dir } = await makeProfile()
  try {
    const first = await disableAllPlugins({ home })
    assert.equal(first.ok, true)
    const pkgAfterFirst = await readFile(join(dir, 'package.json'), 'utf8')
    const patchAfterFirst = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')

    const second = await disableAllPlugins({ home })
    assert.equal(second.ok, true)
    assert.equal(second.changed, false, '已经全部关闭时应为 changed:false')
    assert.deepEqual(second.bundlesDisabled, [])
    assert.deepEqual(second.entriesDisabled, [])
    assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), pkgAfterFirst)
    assert.equal(await readFile(join(dir, 'cordis.patch.yml'), 'utf8'), patchAfterFirst)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('disableAllPlugins：profile 里没有第三方插件 → changed:false、不改文件', async () => {
  const { home, dir } = await makeProfile({
    bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
    patch: '- id: ui-theme\n  name: "@deepseek-ai/dsh-client-ui-theme"\n  config:\n    preference: light\n',
  })
  try {
    const before = await readFile(join(dir, 'package.json'), 'utf8')
    const result = await disableAllPlugins({ home })
    assert.equal(result.ok, true)
    assert.equal(result.changed, false)
    assert.deepEqual(result.bundlesDisabled, [])
    assert.deepEqual(result.entriesDisabled, [])
    assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), before)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('disableAllPlugins：找不到 profile 时安全地 no-op，不抛错', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-guard-empty-'))
  try {
    const result = await disableAllPlugins({ home })
    assert.equal(result.ok, true)
    assert.equal(result.changed, false)
    assert.equal(result.profile, null)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('disableAllPlugins：没有 cordis.patch.yml 时也能工作（只移除 bundles）', async () => {
  const { home, dir } = await makeProfile({ patch: null })
  try {
    const result = await disableAllPlugins({ home })
    assert.equal(result.ok, true)
    assert.equal(result.changed, true)
    assert.deepEqual(result.entriesDisabled, [])
    assert.ok(result.bundlesDisabled.includes('dsh-context'))
    // 没有 patch 条目就不新建 patch 文件
    await assert.rejects(readFile(join(dir, 'cordis.patch.yml'), 'utf8'))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('restorePlugins：把 package.json 与 cordis.patch.yml 恢复为更新前原文', async () => {
  const { home, dir } = await makeProfile()
  try {
    const packageBefore = await readFile(join(dir, 'package.json'), 'utf8')
    const patchBefore = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    const result = await disableAllPlugins({ home })
    assert.equal(result.ok, true)

    const restored = await restorePlugins(result.backupFile)
    assert.equal(restored.ok, true, JSON.stringify(restored))
    assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), packageBefore)
    assert.equal(await readFile(join(dir, 'cordis.patch.yml'), 'utf8'), patchBefore)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('restorePlugins：备份文件不存在时返回 ok:false 而不是抛错', async () => {
  const result = await restorePlugins(join(tmpdir(), 'definitely-not-here-' + Date.now() + '.json'))
  assert.equal(result.ok, false)
  assert.match(result.error, /回滚插件配置失败/)
})

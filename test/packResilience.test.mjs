import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

/**
 * 2026-12-15 真机事故：Windows 的 bsdtar 遇到第一个打不开的条目（被 Defender 拦住的 .sh）
 * 会中止后续目录的遍历 —— 结果 zip 只有 483 MB，attachments、profiles/<profile>/node_modules、
 * data 等整批目录都没进包，但 tar 仍写出合法 zip 且只报一条错。
 *
 * 修复：预扫不可读脚本 / 断链 → 动态 --exclude；解析 tar 报错路径 → 排除重试；
 * 最终失败时删掉半成品 zip；成功时回报 skippedUnreadable。
 */
const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'lib', 'mainHarness.js'), 'utf8')
const routesSrc = readFileSync(join(here, '..', 'lib', 'routes.js'), 'utf8')
const clientSrc = readFileSync(join(here, '..', 'client.js'), 'utf8')

test('整包：tar 遇到不可读文件要能自动排除并重试（不能半截就交付）', () => {
  assert.ok(src.includes('parseUnreadable'), '应解析 tar 报出的不可读路径')
  assert.ok(src.includes('runTar('), '应封装可重跑的 tar 调用')
  assert.ok(
    /for\s*\(\s*let\s+attempt\s*=\s*0;\s*attempt\s*<=\s*12;\s*attempt\+\+\s*\)/.test(src),
    '应有排除重试循环',
  )
  assert.ok(src.includes('skippedUnreadable'), '应记录被跳过的不可读文件')
  assert.ok(src.includes('collectUnreadableFiles'), '应预扫不可读文件/断链')
})

test('整包：profile node_modules 里的符号链接要全部排除（新机解压无权建 symlink）', () => {
  assert.ok(src.includes('export function collectSymlinks'), '应有递归列出符号链接的函数')
  assert.ok(src.includes('for (const linkRel of collectSymlinks(nmDir))'), '排除逻辑应使用 collectSymlinks')
  assert.ok(
    !src.includes('for (const brokenName of findBrokenLinks(nmDir))'),
    '不能只排除断链——有效的 host 本地链接也要排除',
  )
})

test('整包：tar 失败或门检不过时必须删掉半成品 zip', () => {
  const failBlock = src.slice(src.indexOf("if (runResult.code !== 0)"), src.indexOf("if (runResult.code !== 0)") + 900)
  assert.ok(
    /nodeFs\.rmSync\(outFile,\s*\{\s*force:\s*true\s*\}\)/.test(failBlock),
    'tar 非零退出时应删除 outFile',
  )
  const checkFail = src.slice(src.indexOf('if (!check.ok)'), src.indexOf('if (!check.ok)') + 400)
  assert.ok(
    /nodeFs\.rmSync\(outFile,\s*\{\s*force:\s*true\s*\}\)/.test(checkFail),
    '门检失败时应删除 outFile',
  )
})

test('整包：路由错误要带 tar 的真实原因，不再只给固定文案', () => {
  assert.ok(routesSrc.includes('detail'), '应从 result.output 提取错误行')
  assert.ok(routesSrc.includes('skippedUnreadable'), '成功响应应带上 skippedUnreadable')
})

test('整包：客户端要提示跳过的文件数、进度窗要显示失败状态', () => {
  assert.ok(clientSrc.includes('mainPackSkipped'), '应提示跳过了多少不可读文件')
  assert.ok(clientSrc.includes("progress.phase === 'error'"), '进度窗标题应区分失败态')
})

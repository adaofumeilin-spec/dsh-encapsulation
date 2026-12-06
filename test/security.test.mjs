import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = fileURLToPath(new URL('..', import.meta.url))

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

/** 真实 API Key 的形态：sk- 后面跟一长串字母数字。 */
const SECRET = /sk-[A-Za-z0-9]{20,}/g

test('包内源码/文档不含任何真 API Key 字面量', () => {
  const files = walk(root).filter((file) => /\.(js|mjs|json|md|yml|yaml|svg)$/i.test(file))
  assert.ok(files.length > 5, '应该扫到包内文件')
  const hits = []
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const matched = text.match(SECRET)
    if (matched !== null) hits.push({ file, count: matched.length })
  }
  assert.deepEqual(hits, [], '包里不该出现真 key：' + JSON.stringify(hits))
})

test('封包导出默认不带密钥与会话（前端初始值 + 后端默认值）', () => {
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  assert.match(
    client,
    /useState\(\{\s*runtime: false,\s*deps: false,\s*sessions: false,\s*secrets: false\s*\}\)/,
    '导出选项默认全关',
  )
  const routes = readFileSync(join(root, 'lib', 'routes.js'), 'utf8')
  assert.match(routes, /secrets: body\.includeSecrets === true/, '密钥必须显式勾选')
  assert.match(routes, /sessions: body\.includeSessions === true/, '会话必须显式勾选')
})

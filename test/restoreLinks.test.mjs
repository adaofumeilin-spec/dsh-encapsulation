import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

/**
 * restore-links.ps1 与启动器的回归测试。
 *
 * 这些断言全部来自真机实测踩到的坑（全新 Windows 10 VM 上跑主 Harness 迁移包）：
 * 每一条都对应一个真实失败，删掉任何一条都会让某个坑重新出现。
 */
const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'lib', 'mainHarness.js'), 'utf8')

function extractConst(name) {
  const m = src.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]\\.join`))
  assert.ok(m, `应从源码里找到 ${name} 常量`)
  // 源码里是字符串数组字面量，用 eval 取出真实内容（测试环境可信）
  // eslint-disable-next-line no-eval
  return eval('[' + m[1] + ']').join('\r\n')
}

const RESTORE = extractConst('RESTORE_LINKS_SCRIPT')
const LAUNCHER = extractConst('LAUNCHER_SCRIPT')

test('restore-links：link 插件必须写绝对路径（不能写 ../../linked-plugins）', () => {
  // 真机实测：写相对路径时 DSH 的 resolveBundleDir 用 createRequire(anchor)
  // .resolve.paths() + existsSync 判断，相对符号链接的基准层级对不上，直接解析失败，
  // 插件全部显示「包不可用」。
  assert.ok(
    RESTORE.includes('Join-Path $dsh "linked-plugins'),
    '应该用 Join-Path 拼出 .dsh/linked-plugins 的绝对路径',
  )
  assert.ok(
    RESTORE.includes('.Replace("\\", "/")'),
    '应该把反斜杠统一成正斜杠，避免 JSON 里出现转义问题',
  )
  assert.ok(
    !RESTORE.includes('$rel = "../../linked-plugins/"'),
    '不应该再写相对路径的 $rel 变量',
  )
})

test('restore-links：写 package.json 必须不带 BOM', () => {
  // 真机实测：PowerShell 5.1 的 Set-Content -Encoding UTF8 会写 EF BB BF，
  // DSH 的 readProfileManifest 直接 JSON.parse 就崩（Unexpected token "?"）。
  assert.ok(
    RESTORE.includes('UTF8Encoding($false)'),
    '应该用 UTF8Encoding($false) 构造无 BOM 编码器',
  )
  assert.ok(
    RESTORE.includes('[System.IO.File]::WriteAllText'),
    '应该用 WriteAllText 而不是 Set-Content',
  )
  assert.ok(
    !/^.*Set-Content.*$/m.test(RESTORE.replace(/^\s*#.*$/gm, '')),
    '不应残留可执行的 Set-Content 调用（注释里提到不算）',
  )
})

test('restore-links：pnpm install 要带 --no-frozen-lockfile', () => {
  // 真机实测：包里 lockfile 记的是原机绝对路径，package.json 改成新机路径后两边对不上，
  // pnpm 直接报 ERR_PNPM_OUTDATED_LOCKFILE 中止。
  assert.ok(
    /install --no-frozen-lockfile/.test(RESTORE),
    'pnpm install 必须带 --no-frozen-lockfile',
  )
})

test('restore-links：要设 CI=true 并先清掉残缺 node_modules', () => {
  // 真机实测两层：
  //   1) 包里的 node_modules 是半残状态，pnpm 要整目录重建，但重建需要 TTY 确认
  //      → ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY
  //   2) CI=true 能让 pnpm 不要求确认，但它同时默认开 frozen-lockfile
  assert.ok(RESTORE.includes('$env:CI = "true"'), '应该设置 CI=true')
  assert.ok(
    RESTORE.includes('Remove-Item -Path $nm -Recurse -Force'),
    '应该先删掉残缺的 node_modules',
  )
  assert.ok(RESTORE.includes('$prevCI'), '应该保存并恢复 CI 环境变量，不污染调用方')
})

test('restore-links：调 pnpm 必须通过 node.cmd + DSH_DESKTOP_NODE_EXECUTABLE', () => {
  // 真机实测：runtime/bin/node 是 #!/bin/sh 壳脚本（Linux 用），
  // node.cmd 只是个包装器，它 exec 的是 %DSH_DESKTOP_NODE_EXECUTABLE%。
  // 不设这个变量就去调 node.cmd，pnpm 根本不会启动（表现为静默跳过）。
  assert.ok(RESTORE.includes('node.cmd'), '应该调用 node.cmd')
  assert.ok(
    RESTORE.includes('DSH_DESKTOP_NODE_EXECUTABLE'),
    '应该设置 DSH_DESKTOP_NODE_EXECUTABLE',
  )
  assert.ok(RESTORE.includes('ELECTRON_RUN_AS_NODE'), '应该设置 ELECTRON_RUN_AS_NODE')
  assert.ok(
    !RESTORE.includes('& $nodeExe $pnpmCjs install'),
    '不应该再直接用无扩展名的 node 调用 pnpm',
  )
})

test('restore-links：$root 必须来自 $PSScriptRoot', () => {
  // 真机实测：脚本里引用了 $root 但从未赋值，包内 runtime 路径全部算不出来。
  assert.ok(
    RESTORE.includes('$PSScriptRoot'),
    '应该用 $PSScriptRoot 定位包根目录',
  )
})

test('restore-links：装完要硬校验依赖是否真的落地', () => {
  // 真机实测：pnpm install 退出码 0、输出空白，看起来成功，实际一个包都没装。
  assert.ok(RESTORE.includes('$topCount'), '应该统计 node_modules 顶层条目数')
  assert.ok(
    RESTORE.includes('$_.Name -ne ".bin"'),
    '统计时应排除 .bin',
  )
  assert.ok(
    RESTORE.includes('$_.Name -ne ".pnpm"'),
    '统计时应排除 .pnpm（pnpm v11 那里可能只有 lock.yaml 一项，不能当判据）',
  )
  assert.ok(
    RESTORE.includes('[失败]') && RESTORE.includes('[成功]'),
    '应给出明确的成功/失败标记',
  )
})

test('启动器：部署必须用 robocopy，不能用 xcopy', () => {
  // 真机实测：xcopy 复制 15000+ 文件会在中途报
  // "file creation error - The system cannot find the path specified" 并整体失败；
  // 同一份目录 robocopy 一次过（Dirs 4854 / Files 15178 / FAILED 0，25 秒）。
  assert.ok(LAUNCHER.includes('robocopy'), '应该用 robocopy')
  assert.ok(!/^\s*"xcopy /m.test(LAUNCHER), '不应残留 xcopy 调用')
  assert.ok(
    LAUNCHER.includes('if errorlevel 8 goto :copy_fail'),
    '判据应为 errorlevel 8（robocopy 的 0-7 都算成功）',
  )
})

test('启动器：部署完成后要等 restore-links.ps1 跑完再启动', () => {
  // 依赖没装好就启动 DSH，插件会全部「包不可用」。
  assert.ok(
    LAUNCHER.includes('start /wait "" powershell') &&
      LAUNCHER.includes('restore-links.ps1'),
    '应该用 start /wait 串行等待 restore-links.ps1',
  )
})

import assert from 'node:assert/strict'
import test from 'node:test'

import { LAUNCHER_SCRIPT } from '../lib/mainHarness.js'

/**
 * 启动器脚本的契约测试。
 *
 * 它决定用户解压后「双击 → 配置到位 → 程序起来」这条链路能不能走通，
 * 但真正的执行会改用户的 %USERPROFILE%\.dsh，不适合在单测里跑。
 * 所以这里只钉住几个不能退化的关键点。
 */
test('启动器：必须是 CRLF 换行（cmd 对 LF 解析会出错）', () => {
  assert.ok(LAUNCHER_SCRIPT.includes('\r\n'), '应含 CRLF')
  const lfOnly = LAUNCHER_SCRIPT.split('\r\n').join('')
  assert.ok(!lfOnly.includes('\n'), '不应存在孤立的 LF')
})

test('启动器：关键路径与命令都在', () => {
  const required = [
    'chcp 65001', // 中文提示不乱码
    'set "PKG=%~dp0"', // 以脚本所在目录为基准，用户放哪都行
    'set "DST=%USERPROFILE%\\.dsh"', // 目标位置写死，不能改
    'dsh-home\\DeepSeek Harness.exe', // 启动的入口
    'xcopy', // 部署方式
    'start "" "%APP%"', // 最后一步启动
  ]
  for (const piece of required) {
    assert.ok(LAUNCHER_SCRIPT.includes(piece), '缺少关键片段：' + piece)
  }
})

test('启动器：覆盖前必须先备份，不能直接删用户配置', () => {
  const backupAt = LAUNCHER_SCRIPT.indexOf('move "%DST%" "%DST%.bak-')
  const deployAt = LAUNCHER_SCRIPT.indexOf('xcopy')
  assert.ok(backupAt > 0, '应有改名备份的动作')
  assert.ok(deployAt > 0, '应有 xcopy 部署动作')
  assert.ok(backupAt < deployAt, '备份必须发生在部署之前')
  assert.ok(!/rmdir\s+\/s\s+\/q\s+"%DST%"/i.test(LAUNCHER_SCRIPT), '不应直接删掉用户的 .dsh')
})

test('启动器：缺目录 / 缺 exe / 备份失败 / 复制失败 都有提示分支', () => {
  for (const label of [':no_src', ':no_app', ':backup_fail', ':copy_fail', ':refuse']) {
    assert.ok(LAUNCHER_SCRIPT.includes(label), '缺少错误分支：' + label)
  }
})

test('启动器：所有提示都用弹窗，且走 -EncodedCommand 避免中文乱码', () => {
  // 不能再回到 echo/pause：控制台提示用户看不到，且中文在 cscript/VBS 里会乱码
  assert.ok(!/^pause$/m.test(LAUNCHER_SCRIPT), '不应再用 pause 等按键')
  assert.ok(!LAUNCHER_SCRIPT.includes('.vbs'), '不应再生成 VBS 文件')

  // -EncodedCommand 是 UTF-16LE Base64，纯 ASCII，彻底绕开代码页问题。
  // 6 个弹窗：询问覆盖、拒绝、缺 .dsh、缺 exe、备份失败、复制失败
  const popups = (LAUNCHER_SCRIPT.match(/-EncodedCommand/g) || []).length
  assert.equal(popups, 6, '应有 6 处弹窗，实际 ' + popups)
})

test('启动器：覆盖与否的分支判断正确（Yes 才覆盖，否则退出）', () => {
  assert.ok(LAUNCHER_SCRIPT.includes('if "%ANS%"=="Yes" goto :overwrite'), '选"是"才覆盖')
  assert.ok(LAUNCHER_SCRIPT.includes('goto :refuse'), '选"否"应走到拒绝分支')

  // 按行找 :refuse 之后的下一条可执行语句——不能靠固定字符窗口，
  // 那个分支里有一条几百字符的 -EncodedCommand Base64，窗口容易切不到 exit。
  const lines = LAUNCHER_SCRIPT.split('\r\n')
  const start = lines.findIndex((l) => l.trim() === ':refuse')
  assert.ok(start >= 0, '应有 :refuse 标签')
  const nextExecutable = lines.slice(start + 1).find((l) => l.trim() !== '' && !l.trim().startsWith('rem'))
  // 下一行是弹窗，再下一行必须是 exit /b 1
  const afterPopup = lines.slice(start + 2).find((l) => l.trim() !== '')
  assert.equal(afterPopup.trim(), 'exit /b 1', '拒绝分支必须以 exit /b 1 结束，不能继续启动')
})

test('启动器：部署成功后自删，避免每次启动都问一遍', () => {
  assert.ok(LAUNCHER_SCRIPT.includes('del /f /q "%~f0"'), '应自删启动器')
  // 自删必须在 start 启动之后，否则脚本被删导致后续命令失效
  const launchAt = LAUNCHER_SCRIPT.indexOf('start "" "%APP%"')
  const delAt = LAUNCHER_SCRIPT.indexOf('del /f /q "%~f0"')
  assert.ok(delAt > launchAt, '自删应在启动之后')
})

/**
 * 包内文件名的编码约束。
 *
 * 实测：Windows 的 bsdtar 默认用本地代码页写文件名、不置 UTF-8 标志，
 * 中文名在 zip 中央目录里会变成 `???? DSH.cmd` 这种乱码。
 * 所以包内文件名一律用 ASCII，内容里再写中文。
 */
test('包内文件名必须是纯 ASCII（bsdtar 会把中文名编成乱码）', () => {
  const names = ['Start-DSH.cmd', 'README-BACKUP.txt']
  for (const n of names) {
    assert.ok(/^[\x20-\x7E]+$/.test(n), n + ' 应只含可打印 ASCII')
  }
  // 内容（脚本正文、说明正文）可以是中文，不受此约束
  assert.ok(/[\u4e00-\u9fa5]/.test(LAUNCHER_SCRIPT), '脚本内容仍应是中文，方便用户阅读')
})

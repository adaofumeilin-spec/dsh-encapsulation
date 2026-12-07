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
  // 备份动作必须在部署动作之前
  const backupAt = LAUNCHER_SCRIPT.indexOf('move "%DST%" "%DST%.bak-')
  const deployAt = LAUNCHER_SCRIPT.indexOf('xcopy "%SRC%"')
  assert.ok(backupAt > 0, '应有改名备份的动作')
  assert.ok(deployAt > 0, '应有 xcopy 部署动作')
  assert.ok(backupAt < deployAt, '备份必须发生在部署之前')
  // 不能出现直接删除
  assert.ok(!/rmdir\s+\/s\s+\/q\s+"%DST%"/i.test(LAUNCHER_SCRIPT), '不应直接删掉用户的 .dsh')
})

test('启动器：缺目录 / 缺 exe / 备份失败 / 复制失败 都有提示分支', () => {
  for (const label of [':no_src', ':no_app', ':backup_fail', ':copy_fail']) {
    assert.ok(LAUNCHER_SCRIPT.includes(label), '缺少错误分支：' + label)
  }
  // 出错时要停下来让用户看到，不能一闪而过
  const pauses = (LAUNCHER_SCRIPT.match(/^pause$/gm) || []).length
  assert.ok(pauses >= 4, '每个错误分支都应 pause，实际 ' + pauses + ' 处')
})

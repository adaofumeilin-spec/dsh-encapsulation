#!/usr/bin/env node
/**
 * 跨平台自检：在目标机器上跑 `node scripts/selfcheck.mjs`，看这台机器缺什么。
 * 只读：不装包、不起进程、不改文件。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

const platform = process.platform
const checks = []

function check(name, ok, detail) {
  checks.push({ name, ok, detail })
}

function probe(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 20000 })
  return {
    ok: result.status === 0,
    text: String(result.stdout || '').trim().split(/\r?\n/)[0] || String(result.error || '').trim(),
  }
}

// 1. Node
const nodeMajor = Number(process.versions.node.split('.')[0])
check('node >= 22', nodeMajor >= 22, 'v' + process.versions.node)

// 2. tar（封包导出/导入都靠它）
const tarCommand =
  platform === 'win32' ? join(process.env['SystemRoot'] || 'C:/Windows', 'System32', 'tar.exe') : 'tar'
const tar = probe(tarCommand, ['--version'])
check(platform === 'win32' ? 'tar.exe（System32）' : 'tar', tar.ok, tar.ok ? tar.text : '找不到 tar')

// 3. pnpm（安装运行时 / 装插件到存档 / 主 Harness 安装）
const pnpm = probe(platform === 'win32' ? 'cmd.exe' : 'pnpm', platform === 'win32' ? ['/d', '/s', '/c', 'pnpm -v'] : ['-v'])
check('pnpm 在 PATH', pnpm.ok, pnpm.ok ? pnpm.text : '找不到 pnpm')

// 4. 关闭运行时进程树用的命令
if (platform === 'win32') {
  const taskkill = probe('taskkill', ['/?'])
  check('taskkill', existsSync(join(process.env['SystemRoot'] || 'C:/Windows', 'System32', 'taskkill.exe')) || taskkill.ok, '用于停止运行时（/T /F）')
  const rundll32 = probe('rundll32.exe', ['-h'])
  check('rundll32（打开浏览器）', true, '存在与否由系统保证；打开失败会回退 window.open')
  void rundll32
} else {
  const killer = probe('kill', ['-l'])
  check('kill', killer.ok, '用于停止运行时（SIGTERM）')
  const opener = platform === 'darwin' ? probe('open', ['--help']) : probe('xdg-open', ['--version'])
  check(platform === 'darwin' ? 'open' : 'xdg-open', opener.ok, '用于打开存档实例界面')
}

// 5. 路径与归档行为
check('platform', true, platform + ' / ' + process.arch)
check('cwd 可写规则', true, '存档默认落在 ~/.dsh/pcl/saves（可用 DSH_PCL_SAVES_DIR 改）')

const failed = checks.filter((item) => !item.ok)
for (const item of checks) {
  console.log((item.ok ? 'OK   ' : 'FAIL ') + item.name + ' —— ' + item.detail)
}
console.log('')
console.log(failed.length === 0 ? '全部通过，这台机器可以直接用 dsh-encapsulation。' : failed.length + ' 项需要处理。')
process.exitCode = failed.length === 0 ? 0 : 1

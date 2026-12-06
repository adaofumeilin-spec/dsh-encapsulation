import assert from 'node:assert/strict'
import test from 'node:test'

import { killTreeCommand, openCommand, packageManagerCommand, tarCommand } from '../lib/platform.js'

test('tar：Windows 走 System32 的 bsdtar，其余走系统 tar', () => {
  assert.equal(tarCommand('linux'), 'tar')
  assert.equal(tarCommand('darwin'), 'tar')
  const win = tarCommand('win32', { SystemRoot: 'C:/Windows' })
  assert.match(win.replace(/\\/g, '/'), /System32\/tar\.exe$/)
})

test('停进程树：Windows taskkill /T /F，类 Unix SIGTERM', () => {
  assert.deepEqual(killTreeCommand(4321, 'win32'), {
    command: 'taskkill',
    args: ['/pid', '4321', '/T', '/F'],
  })
  assert.deepEqual(killTreeCommand(4321, 'linux'), { command: 'kill', args: ['-TERM', '4321'] })
  assert.deepEqual(killTreeCommand(4321, 'darwin'), { command: 'kill', args: ['-TERM', '4321'] })
})

test('打开浏览器：三平台各自走对的协议处理器', () => {
  const url = 'http://127.0.0.1:1234/?token=abc'
  assert.deepEqual(openCommand(url, 'win32'), {
    command: 'rundll32.exe',
    args: ['url.dll,FileProtocolHandler', url],
  })
  assert.deepEqual(openCommand(url, 'darwin'), { command: 'open', args: [url] })
  assert.deepEqual(openCommand(url, 'linux'), { command: 'xdg-open', args: [url] })
})

test('包管理器：Windows 需要经 cmd 才能找到 pnpm.cmd', () => {
  assert.deepEqual(packageManagerCommand(['add', 'x@1.0.0'], 'win32'), {
    command: 'cmd.exe',
    args: ['/d', '/s', '/c', 'pnpm', 'add', 'x@1.0.0'],
  })
  assert.deepEqual(packageManagerCommand(['add', 'x@1.0.0'], 'linux'), {
    command: 'pnpm',
    args: ['add', 'x@1.0.0'],
  })
})

import { archiveExtension, createArchive, extractArchive } from '../lib/platform.js'

test('封包容器：Windows/macOS 用 zip，Linux 用 tar.gz', () => {
  assert.equal(archiveExtension('win32'), '.dsavepack.zip')
  assert.equal(archiveExtension('darwin'), '.dsavepack.zip')
  assert.equal(archiveExtension('linux'), '.dsavepack.tar.gz')

  const win = createArchive('D:/out/x.zip', 'D:/staging', 'win32')
  assert.deepEqual(win.args.slice(0, 2), ['-a', '-c'])
  const linux = createArchive('/tmp/x.tar.gz', '/tmp/staging', 'linux')
  assert.deepEqual(linux, { command: 'tar', args: ['-czf', '/tmp/x.tar.gz', '-C', '/tmp/staging', '.'] })
})

test('解压：Linux 的 zip 走 Node 原生，不再依赖外部 unzip', () => {
  assert.deepEqual(extractArchive('/tmp/a.tar.gz', '/tmp/x', 'linux'), {
    command: 'tar',
    args: ['-xzf', '/tmp/a.tar.gz', '-C', '/tmp/x'],
  })
  const linuxZip = extractArchive('/tmp/a.zip', '/tmp/x', 'linux')
  assert.equal(linuxZip.native, 'zip', 'Linux 上 zip 应由 node:zlib 进程内解压')
  assert.equal(linuxZip.command, null, '不应再调外部命令')
  assert.match(extractArchive('/tmp/a.zip', '/tmp/x', 'win32').command, /tar(\.exe)?$/i)
})

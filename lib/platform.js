/**
 * 平台差异集中在这里：打归档、收进程树、打开浏览器。
 * 每个函数都能传入 platform/env 来做单测 —— 没装 Linux 也能验证 Linux 分支。
 */
import { join } from 'node:path'

/** 打/解 zip 用的 tar：Windows 用 System32 的 bsdtar，其余用系统 tar。 */
export function tarCommand(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return 'tar'
  const root = env['SystemRoot'] || 'C:/Windows'
  return join(root, 'System32', 'tar.exe')
}

/** 停一个进程及其整棵子树。 */
export function killTreeCommand(pid, platform = process.platform) {
  if (platform === 'win32') return { command: 'taskkill', args: ['/pid', String(pid), '/T', '/F'] }
  return { command: 'kill', args: ['-TERM', String(pid)] }
}

/** 把 URL 交给系统默认浏览器（不是文件管理器）。 */
export function openCommand(url, platform = process.platform) {
  if (platform === 'win32') return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] }
  if (platform === 'darwin') return { command: 'open', args: [url] }
  return { command: 'xdg-open', args: [url] }
}

/** 跑包管理器：Windows 需要 cmd 才能找到 pnpm.cmd，其余直接调 pnpm。 */
export function packageManagerCommand(args, platform = process.platform) {
  if (platform === 'win32') return { command: 'cmd.exe', args: ['/d', '/s', '/c', 'pnpm', ...args] }
  return { command: 'pnpm', args }
}

/**
 * 封包容器：bsdtar 能直接写 zip（Windows / macOS），GNU tar 不能，
 * 所以 Linux 上用 tar.gz；导入时按扩展名选解压命令。
 */
export function archiveFormat(platform = process.platform) {
  return platform === 'linux' ? 'tgz' : 'zip'
}

export function archiveExtension(platform = process.platform) {
  return archiveFormat(platform) === 'tgz' ? '.dsavepack.tar.gz' : '.dsavepack.zip'
}

export function createArchive(target, sourceDir, platform = process.platform) {
  if (archiveFormat(platform) === 'tgz') {
    return { command: 'tar', args: ['-czf', target, '-C', sourceDir, '.'] }
  }
  return { command: tarCommand(platform), args: ['-a', '-c', '-f', target, '-C', sourceDir, '.'] }
}

export function extractArchive(file, destDir, platform = process.platform) {
  if (/\.(tar\.gz|tgz)$/i.test(file)) {
    return { command: 'tar', args: ['-xzf', file, '-C', destDir] }
  }
  if (platform === 'linux') {
    // 这里原本调外部 unzip，但干净的 Ubuntu / Debian / Alpine 默认都没有它，
    // 跨平台导入 Windows 导出的 .zip 会直接失败（实测 `unzip: command not found`）。
    // 改成交给 lib/zip.js 用 Node 原生解压：native 标记让调用方走进程内解压。
    return { command: null, args: [], native: 'zip' }
  }
  return { command: tarCommand(platform), args: ['-x', '-f', file, '-C', destDir] }
}

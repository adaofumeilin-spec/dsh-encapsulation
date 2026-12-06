/**
 * dsh-encapsulation
 *
 * 把 dshPCL 那套「存档 = 隔离实例」的范式搬进 DeepSeek Harness：
 *   - 左侧菜单多一个「存档管理」入口（Client 半注册 sidebar.panellist + main）；
 *   - 点进去是 dshPCL 的存档工作台：存档列表 / 隔离自检 / 运行时 / 插件装载 / 市场 / 启动；
 *   - Host 半只做两件事：读真实的 saves 目录，把结果以 JSON 挂在 /dshpcl/* 上。
 *
 * 边界：
 *   - 存档本体只读（改名 / 删除 / 新建是显式动作）；
 *   - 插件装载只写 saves/<id>/plugins.json；
 *   - 启动运行时是真进程（自己的 DSH_HOME、自己的工作区、自己的端口），可停。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createRoutes } from './lib/routes.js'
import { createRuntimeManager } from './lib/runtime.js'
import { createStore } from './lib/store.js'

export const name = 'dsh-encapsulation'
export const inject = ['webServer']

// 默认落在用户目录，别人装上就能用；要用别的位置就设 DSH_PCL_SAVES_DIR 或 patch 里的 savesDir。
const DEFAULT_SAVES_DIR = process.env['DSH_PCL_SAVES_DIR'] || join(homedir(), '.dsh', 'pcl', 'saves')
const DEFAULT_MARKET_INDEX = 'https://awesome-dsh-plugin.com/plugins.json'

function resolveCacheFile(config) {
  const raw = (config && config.marketCacheFile) || ''
  if (typeof raw === 'string' && raw.trim() !== '') return raw
  return join(homedir(), '.dsh', 'data', 'dsh-encapsulation', 'market-cache.json')
}

export function apply(ctx, config = {}) {
  const savesDir = (config && config.savesDir) || DEFAULT_SAVES_DIR
  const fetchTimeoutMs = Number((config && config.fetchTimeoutMs) || 15000)
  const marketIndexUrl = (config && config.marketIndexUrl) || DEFAULT_MARKET_INDEX

  const store = createStore({ savesDir, cacheFile: resolveCacheFile(config), fetchTimeoutMs })
  const runtime = createRuntimeManager({
    savesDir,
    profileName: (config && config.profileName) || undefined,
  })

  const log = (level, message) => {
    const line = '[dsh-encapsulation] ' + message
    if (level === 'error') ctx.logger?.error?.(line)
    else if (level === 'warn') ctx.logger?.warn?.(line)
    else ctx.logger?.info?.(line)
  }

  // 主 Harness 的插件安装走宿主自己的 pluginManager（可选服务）。
  let pluginManager = null
  ctx.inject(['pluginManager'], (peer) => {
    pluginManager = peer.pluginManager
  })

  const routes = createRoutes({
    webServer: ctx.webServer,
    store,
    runtime,
    log,
    marketIndexUrl,
    fetchTimeoutMs,
    fallbackSavesDir: savesDir,
    getPluginManager: () => pluginManager,
    profileName: (config && config.profileName) || process.env['DSH_PCL_PROFILE'] || 'web',
  })

  log('info', '已挂载 /dshpcl/*（saves: ' + store.savesDir + '）')

  ctx.effect(() => () => {
    routes.dispose()
    runtime.dispose()
  })
}

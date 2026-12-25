/* dsh-encapsulation — Client half.
 *
 * 在左侧菜单注册「存档管理」，点进去是存档工作台：
 *   存档列表 | 隔离五条 / 运行时 / 插件 / 市场 / 日志
 *
 * 数据只走同源的 /dsh-encapsulation/*（Host 半实现），不读别的插件的 DOM，也不改 document.body。
 */
window.__ModuleLoader__.load({
  id: 'dsh-encapsulation',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React
    const NS = 'dsh-encapsulation'

    // ------------------------------------------------------------------ 文案
    const DICT = {
      zh: {
        title: '存档管理',
        subtitle: '存档工作台：一份存档 = 一个隔离实例（自己的 DSH_HOME、工作区、端口、插件清单）',
        create: '新建存档',
        refresh: '刷新',
        loading: '读取中…',
        empty: '还没有存档',
        emptyHint: '点右上角「新建存档」建一份。',
        saves: '存档',
        overview: '概览',
        plugins: '插件',
        market: '市场',
        logs: '日志',
        start: '启动',
        stop: '停止',
        open: '打开',
        rename: '改名',
        remove: '删除',
        mainPackConfirm: '导出整套 DSH + 你的用户数据（插件配置、对话），插件数据按下面勾选的带入。\n约 730 MB、50 秒左右。继续吗？',
        mainPackAppOnly: '只导出程序本体（不含插件与对话），约 390 MB、30 秒左右。\n继续吗？',
        packWithData: '封包 + 数据',
        mainWithUserData: '包含用户数据（插件、对话、凭据）',
        progressPacking: '正在打包',
        progressImporting: '正在导入',
        progressDone: '完成',
        progressError: '失败',
        mainPackSkipped: '已跳过 {n} 个无法读取的文件（通常被杀毒软件拦截）',
        progressMinimize: '收起',
        progressExpand: '展开',
        mainWithUserDataHint: '不勾 = 只打程序本体（约 387 MB），相当于只装一个干净的 DSH；勾上才会出现下面这些选项。',
        mainPackTitle: '打包内容',
        mainPackDeps: '插件（默认全选）',
        mainPackDepsHint: '取消勾选的插件不会写进包，对方 pnpm install 时也不会装。dsh-encapsulation 本身永远保留。',
        mainSelectAll: '全选',
        mainSelectNone: '全不选',
        mainStartPack: '开始打包',
        mainFileName: '文件名',
        mainFileNameHint: '留空自动生成；自己填的话会自动加上「用户harness-」前缀，和存档封包区分开。',
        mainFileNamePlaceholder: '留空 = 用户harness-版本-时间戳',
        saveFileNamePlaceholder: '留空 = 存档包-存档名-时间戳',
        mainOutDir: '导出到',
        mainOutDirHint: '填绝对路径（例如 F:\\DSH备份），不存在会自动创建；留空则放到存档目录下的 exports。',
        mainOutDirPlaceholder: '留空 = 默认 exports 目录',
        mainDataTitle: '插件数据（默认全不带）',
        mainDataHint: '插件数据里可能有你在这个插件设置里填的 API Key——默认一个都不带，勾哪个带哪个。',
        mainDataEmpty: '这台机器上还没有任何插件数据目录。',
        mainIncludeSecrets: '包含 API 凭据（.credentials.yaml，明文）',
        mainPackSecretWarn: '⚠ 这个包里含明文 API 凭据，不要分享给别人。',
        mainOnlyHint: '主 Harness 不是存档：只能刷新、封包与版本更新，不能启动、改名或删除。',
        updateVersion: '版本更新',
        updateChecking: '检查更新…',
        updateAlreadyLatest: '已是最新版本',
        updateAvailableHint: '发现新版本 v{latest}（当前 v{current}）',
        updateCheckFailed: '检查更新失败，点击重试',
        updateConfirmTitle: '更新主 Harness',
        updateConfirmLead: '当前版本 v{current} → 最新版本 v{latest}',
        updateConfirmSize: '安装包 {mb} MB（来自官方更新源，下载后校验 sha512）',
        updateConfirmNote: '更新会下载官方安装程序并启动安装向导；下载校验通过后会先把所有第三方插件设为关闭（原配置备份在 ~/.dsh/data/dsh-encapsulation/update-plugin-guard.json），新版本首次启动只加载官方内核，避免旧插件拖垮新版；装完可在 DSH 的插件管理里逐个重新启用。安装向导若提示「DeepSeek Harness 正在运行，请先在系统托盘中退出应用后重试」，请先从系统托盘退出 DSH，再重新运行已下载的安装程序（~/.dsh/data/dsh-encapsulation/updates/）。用户数据在 ~/.dsh，不受影响；装完重新打开 DSH 即可。若当前主 Harness 是从迁移包解压的非官方安装，向导会装到默认目录（%LOCALAPPDATA%\\Programs\\DeepSeek Harness），不会覆盖原目录，装完请从新位置的 DSH 启动。',
        updatePluginsDisabled: '已关闭 {n} 个第三方插件（原配置已备份），新版本启动时不会加载旧插件；需要时可在 DSH 的插件管理中重新启用',
        updateStart: '下载并更新',
        progressUpdating: '正在下载更新',
        updateStarted: '安装程序已启动，请按向导完成更新',
        updateAlreadyLatestNotice: '当前已是最新版本，无需更新',
        updateDownloading: '正在更新…',
        reveal: '目录',
        isolation: '隔离自检',
        runtime: '运行时',
        env: '环境变量计划',
        packageName: '包',
        version: '版本',
        entry: '入口',
        dshHome: 'DSH_HOME',
        workspace: '工作区',
        port: '端口',
        running: '运行中',
        stopped: '未运行',
        starting: '启动中',
        failed: '启动失败',
        ready: '隔离就绪',
        notReady: '条不合',
        pluginCount: '插件',
        enabled: '启用',
        disabled: '停用',
        install: '装到这份存档',
        installed: '已装',
        search: '搜索插件名 / 描述 / 标签',
        searchBtn: '搜索',
        marketSourceLive: '在线索引',
        marketSourceCache: '缓存索引',
        noPlugins: '这份存档还没装插件',
        noLogs: '还没有启动日志。点「启动」跑一次就会生成。',
        newSaveName: '新存档的名字',
        confirmDelete: '删除存档会连同 saves/ 下的整个目录一起删掉，确定？',
        cancel: '取消',
        confirm: '确定',
        installTargetTitle: '装到哪里？',
        installTargetHint: '主 Harness = 当前 DSH 环境；存档 = 跟随某份存档的隔离实例。',
        installToHarness: '主 Harness',
        installToHarnessDesc: '装进当前 DSH profile，所有会话可见',
        installToSave: '存档',
        installToSaveDesc: '记进某份存档的插件清单，跟随该存档装配',
        pickSaveTitle: '装到哪份存档？',
        openMarket: '打开插件市场',
        installRuntime: '安装运行时',
        installRuntimeHint: '版本号，例如 0.2.2-rc.5；填 latest 装最新',
        pack: '封包',
        packHint: '封包是一个 zip：存档定义 + DSH_HOME（按勾选）+ 可选运行时与依赖。导入时直接识别。',
        exportPack: '导出封包',
        importPack: '导入封包',
        packRuntime: '运行时本体（harness 目录，体积大）',
        packDeps: '插件依赖（node_modules）',
        packSessions: '对话记录（sessions 与附件）',
        packSecrets: 'API 密钥（.credentials.yaml）',
        packExported: '已导出',
        packImported: '已导入为存档',
        packChooseFile: '从本地选择封包（.zip）',
        packServerPath: '或填本机封包路径',
        packListTitle: '本机已导出的封包',
        packNoPacks: '还没有导出过封包',
        secrets: 'API 密钥',
        secretHint: '写进存档自己的 dsh-home/.credentials.yaml（refs 段）。运行中的实例要重启才会读到新值。',
        saveSecret: '保存密钥',
        clear: '清除',
        noSecrets: '这份存档还没有密钥',
        copied: '已复制',
        note: '备注',
        none: '（空）',
        pid: 'PID',
      },
      en: {
        title: 'Saves',
        subtitle: 'Save workbench: one save = one isolated instance (its own DSH_HOME, workspace, port, plugin list)',
        create: 'New save',
        refresh: 'Refresh',
        loading: 'Loading…',
        empty: 'No saves yet',
        emptyHint: 'Use "New save" to create one.',
        saves: 'Saves',
        overview: 'Overview',
        plugins: 'Plugins',
        market: 'Market',
        logs: 'Logs',
        start: 'Start',
        stop: 'Stop',
        open: 'Open',
        rename: 'Rename',
        remove: 'Delete',
        mainPackConfirm: 'Export the whole DSH plus your user data (plugin configs, conversations); plugin data only for the boxes ticked below.\nAbout 730 MB / ~50s. Continue?',
        mainPackAppOnly: 'Export the app only (no plugins or conversations), about 390 MB / ~30s.\nContinue?',
        packWithData: 'Pack + data',
        mainWithUserData: 'Include user data (plugins, conversations, credentials)',
        progressPacking: 'Packing',
        progressImporting: 'Importing',
        progressDone: 'Done',
        progressError: 'Failed',
        mainPackSkipped: 'Skipped {n} unreadable file(s) (usually blocked by antivirus)',
        progressMinimize: 'Collapse',
        progressExpand: 'Expand',
        mainWithUserDataHint: 'Unchecked = app only (~387 MB), a clean DSH with no plugins or history. The options below only apply when checked.',
        mainPackTitle: 'Package contents',
        mainPackDeps: 'Plugins (all selected by default)',
        mainPackDepsHint: 'Unchecked plugins are left out of the pack, so the recipient will not install them either. dsh-encapsulation itself is always kept.',
        mainSelectAll: 'Select all',
        mainSelectNone: 'Select none',
        mainStartPack: 'Start packing',
        mainFileName: 'File name',
        mainFileNameHint: 'Leave empty to auto-generate. A custom name gets the 用户harness- prefix so it is distinguishable from save packs.',
        mainFileNamePlaceholder: 'Empty = 用户harness-<version>-<timestamp>',
        saveFileNamePlaceholder: 'Empty = 存档包-<save name>-<timestamp>',
        mainOutDir: 'Save to',
        mainOutDirHint: 'Absolute path (e.g. D:\\dsh-backup). Created if missing; leave empty for the exports folder under the saves directory.',
        mainOutDirPlaceholder: 'Empty = default exports folder',
        mainDataTitle: 'Plugin data (none by default)',
        mainDataHint: 'Plugin data may contain API keys you entered in that plugin. Nothing is included unless you tick it.',
        mainDataEmpty: 'No plugin data directories on this machine yet.',
        mainIncludeSecrets: 'Include API credentials (.credentials.yaml, plaintext)',
        mainPackSecretWarn: '⚠ This pack contains plaintext API credentials. Do not share it.',
        mainOnlyHint: 'The main Harness is not a save: only refresh, pack and version update are available.',
        updateVersion: 'Update',
        updateChecking: 'Checking…',
        updateAlreadyLatest: 'Already up to date',
        updateAvailableHint: 'New version v{latest} available (current v{current})',
        updateCheckFailed: 'Update check failed, click to retry',
        updateConfirmTitle: 'Update main Harness',
        updateConfirmLead: 'Current v{current} → Latest v{latest}',
        updateConfirmSize: 'Installer {mb} MB (official feed, sha512 verified after download)',
        updateConfirmNote: 'This downloads the official installer and starts the setup wizard. After the download is verified, every third-party plugin is turned off (original config backed up to ~/.dsh/data/dsh-encapsulation/update-plugin-guard.json) so the new version boots with only the official core; re-enable plugins in DSH plugin manager afterwards. If the wizard says "DeepSeek Harness is running, quit it from the system tray and retry", quit DSH from the tray first, then rerun the downloaded installer (~/.dsh/data/dsh-encapsulation/updates/). User data in ~/.dsh is untouched; reopen DSH afterwards. If this main Harness came from an extracted migration pack (not an official install), the wizard installs to the default folder (%LOCALAPPDATA%\\Programs\\DeepSeek Harness) instead of overwriting the old folder; launch DSH from the new location afterwards.',
        updatePluginsDisabled: '{n} third-party plugins were turned off (original config backed up); the new version starts without them — re-enable them in DSH plugin manager when needed',
        updateStart: 'Download and update',
        progressUpdating: 'Downloading update',
        updateStarted: 'Installer started, finish the wizard to update',
        updateAlreadyLatestNotice: 'Already on the latest version',
        updateDownloading: 'Updating…',
        reveal: 'Folder',
        isolation: 'Isolation checks',
        runtime: 'Runtime',
        env: 'Environment plan',
        packageName: 'Package',
        version: 'Version',
        entry: 'Entry',
        dshHome: 'DSH_HOME',
        workspace: 'Workspace',
        port: 'Port',
        running: 'Running',
        stopped: 'Stopped',
        starting: 'Starting',
        failed: 'Failed',
        ready: 'Isolated',
        notReady: 'failing checks',
        pluginCount: 'plugins',
        enabled: 'On',
        disabled: 'Off',
        install: 'Install here',
        installed: 'Installed',
        search: 'Search name / description / tags',
        searchBtn: 'Search',
        marketSourceLive: 'live index',
        marketSourceCache: 'cached index',
        noPlugins: 'No plugins in this save yet',
        noLogs: 'No run log yet. Start it once and the log appears here.',
        newSaveName: 'Name of the new save',
        confirmDelete: 'Deleting removes the whole saves/<id> directory. Continue?',
        cancel: 'Cancel',
        confirm: 'OK',
        installTargetTitle: 'Install where?',
        installTargetHint: 'Main Harness = this DSH profile; Save = the isolated instance of one save.',
        installToHarness: 'Main Harness',
        installToHarnessDesc: 'Install into the current DSH profile, visible to every session',
        installToSave: 'A save',
        installToSaveDesc: 'Record it in one save\'s plugin list and load it with that save',
        pickSaveTitle: 'Which save?',
        openMarket: 'Open plugin market',
        installRuntime: 'Install runtime',
        installRuntimeHint: 'Version, e.g. 0.2.2-rc.5; latest installs the newest',
        pack: 'Packs',
        packHint: 'A pack is one zip: save definition + DSH_HOME (as selected) + optional runtime and deps. Import recognizes it directly.',
        exportPack: 'Export pack',
        importPack: 'Import pack',
        packRuntime: 'Runtime (harness dir, large)',
        packDeps: 'Plugin deps (node_modules)',
        packSessions: 'Conversation records (sessions and attachments)',
        packSecrets: 'API keys (.credentials.yaml)',
        packExported: 'Exported',
        packImported: 'Imported as save',
        packChooseFile: 'Choose a local pack (.zip)',
        packServerPath: 'or a pack path on this machine',
        packListTitle: 'Packs exported on this machine',
        packNoPacks: 'No packs exported yet',
        secrets: 'API keys',
        secretHint: 'Stored in this save\'s own dsh-home/.credentials.yaml (refs). A running instance must restart to pick it up.',
        saveSecret: 'Save key',
        clear: 'Clear',
        noSecrets: 'No keys in this save yet',
        copied: 'Copied',
        note: 'Note',
        none: '(empty)',
        pid: 'PID',
      },
    }
    let translate = (key) => DICT.zh[key] || key
    // 「打开插件市场」由 apply 绑定到宿主 layout；组件通过这个模块级钩子调用。
    let openMarket = () => {}

    // ------------------------------------------------------------------ HTTP
    function apiUrl(path) {
      const base = (typeof document !== 'undefined' && document.baseURI) || window.location.href
      const url = new URL(String(path).replace(/^\/+/, ''), base)
      return url.pathname + url.search
    }

    async function request(path, init) {
      const response = await fetch(apiUrl(path), {
        credentials: 'same-origin',
        cache: 'no-store',
        ...init,
        headers: { accept: 'application/json', ...(init && init.headers ? init.headers : {}) },
      })
      const text = await response.text()
      let data
      try {
        data = text === '' ? {} : JSON.parse(text)
      } catch {
        throw new Error('响应不是 JSON（HTTP ' + response.status + '）：' + text.slice(0, 160))
      }
      if (!response.ok || data.ok === false) throw new Error(data.error || 'HTTP ' + response.status)
      return data
    }

    const getJson = (path) => request(path)
    const postJson = (path, body) =>
      request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      })

    // ------------------------------------------------------------------ 样式
    const STYLES = `
.dshpcl-root{--dp-accent:#2f6bff;--dp-soft:var(--dsw-alias-bg-layer-2);--dp-line:var(--dsw-alias-border-l1);
  display:flex;flex-direction:column;height:100%;min-height:0;box-sizing:border-box;padding:14px 20px 0;
  color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);
  font:14px/1.6 var(--dsh-font-family-content,system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif)}
.dshpcl-root *{box-sizing:border-box}
.dshpcl-root h1,.dshpcl-root h2,.dshpcl-root h3,.dshpcl-root p{margin:0}
.dshpcl-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-shrink:0;padding:6px 0 14px;flex-wrap:wrap}
.dshpcl-title{font-size:22px;font-weight:650;letter-spacing:-.015em}
.dshpcl-sub{color:var(--dsw-alias-label-secondary);font-size:13px;margin-top:4px;max-width:70ch}
.dshpcl-actions{display:flex;gap:8px;flex-wrap:wrap}
.dshpcl-btn{display:inline-flex;align-items:center;gap:6px;min-height:34px;padding:6px 12px;border-radius:8px;
  border:1px solid var(--dp-line);background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;cursor:pointer}
.dshpcl-btn:hover:not(:disabled){background:var(--dp-soft)}
.dshpcl-btn:disabled{opacity:.5;cursor:not-allowed}
.dshpcl-btn.primary{background:var(--dp-accent);border-color:var(--dp-accent);color:#fff}
.dshpcl-btn.primary:hover:not(:disabled){background:var(--dp-accent);opacity:.92}
.dshpcl-btn.danger{color:var(--dsw-alias-state-error-primary)}
.dshpcl-btn.small{min-height:28px;padding:3px 9px;font-size:12px;border-radius:7px}
.dshpcl-layout{display:grid;grid-template-columns:minmax(236px,300px) minmax(0,1fr);gap:14px;flex:1;min-height:0;padding-bottom:14px}
.dshpcl-list{display:flex;flex-direction:column;min-height:0;border:1px solid var(--dp-line);border-radius:12px;
  background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.dshpcl-list-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;
  font-size:12px;color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dp-line);flex-shrink:0}
.dshpcl-list-body{overflow:auto;min-height:0;padding:6px}
.dshpcl-row{display:flex;flex-direction:column;gap:6px;width:100%;text-align:left;padding:10px 11px;border-radius:9px;
  border:1px solid transparent;background:transparent;color:inherit;font:inherit;cursor:pointer}
.dshpcl-row:hover{background:var(--dp-soft)}
.dshpcl-row.active{background:color-mix(in srgb,var(--dp-accent) 10%,transparent);border-color:color-mix(in srgb,var(--dp-accent) 45%,transparent)}
.dshpcl-row-top{display:flex;align-items:center;gap:8px;min-width:0}
.dshpcl-row-name{font-weight:600;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.dshpcl-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);flex-shrink:0}
.dshpcl-dot.on{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary) 22%,transparent)}
.dshpcl-dot.warn{background:var(--dsw-alias-state-warn-primary)}
.dshpcl-row-meta{font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshpcl-badges{display:flex;gap:5px;flex-wrap:wrap}
.dshpcl-badge{font-size:11px;line-height:1.5;padding:1px 6px;border-radius:999px;background:var(--dp-soft);
  color:var(--dsw-alias-label-secondary);border:1px solid transparent;white-space:nowrap}
.dshpcl-badge.ok{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent)}
.dshpcl-badge.bad{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent)}
.dshpcl-badge.live{color:var(--dp-accent);background:color-mix(in srgb,var(--dp-accent) 12%,transparent)}
.dshpcl-detail{display:flex;flex-direction:column;min-height:0;border:1px solid var(--dp-line);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.dshpcl-detail-head{padding:16px 18px 12px;border-bottom:1px solid var(--dp-line);flex-shrink:0}
.dshpcl-detail-title{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dshpcl-detail-title strong{font-size:19px;font-weight:650}
.dshpcl-detail-path{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:4px;word-break:break-all}
.dshpcl-detail-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.dshpcl-status-line{display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12px;color:var(--dsw-alias-label-secondary);flex-wrap:wrap}
.dshpcl-tabs{display:flex;gap:4px;padding:8px 12px 0;border-bottom:1px solid var(--dp-line);flex-shrink:0;overflow:auto}
.dshpcl-tab{border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);
  font:inherit;font-size:13px;padding:8px 10px 10px;cursor:pointer;white-space:nowrap}
.dshpcl-tab[aria-selected=true]{color:var(--dp-accent);border-bottom-color:var(--dp-accent);font-weight:600}
.dshpcl-pane{overflow:auto;min-height:0;padding:16px 18px 20px;display:flex;flex-direction:column;gap:16px}
.dshpcl-card{border:1px solid var(--dp-line);border-radius:10px;padding:12px 14px;background:var(--dsw-alias-bg-layer-1)}
.dshpcl-card h3{font-size:13px;font-weight:650;color:var(--dsw-alias-label-secondary);letter-spacing:.02em;margin-bottom:8px}
.dshpcl-checks{display:flex;flex-direction:column;gap:2px}
.dshpcl-check{display:flex;align-items:flex-start;gap:9px;padding:6px 0;border-bottom:1px dashed var(--dp-line);font-size:13px}
.dshpcl-check:last-child{border-bottom:0}
.dshpcl-check-icon{width:18px;height:18px;border-radius:50%;flex-shrink:0;display:flex;align-items:center;justify-content:center;
  font-size:11px;font-weight:700;color:#fff;background:var(--dsw-alias-state-success-primary);margin-top:1px}
.dshpcl-check-icon.bad{background:var(--dsw-alias-state-error-primary)}
.dshpcl-check-body{min-width:0;flex:1}
.dshpcl-check-label{font-weight:550}
.dshpcl-check-detail{font-size:12px;color:var(--dsw-alias-label-secondary);word-break:break-all}
.dshpcl-kv{display:grid;grid-template-columns:96px minmax(0,1fr);gap:6px 12px;font-size:13px}
.dshpcl-kv dt{color:var(--dsw-alias-label-secondary)}
.dshpcl-kv dd{margin:0;word-break:break-all;min-width:0}
.dshpcl-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;
  color:var(--dsw-alias-label-secondary);padding:48px 20px;flex:1}
.dshpcl-empty strong{color:var(--dsw-alias-label-primary);font-size:16px}
.dshpcl-plugins{display:flex;flex-direction:column;gap:8px}
.dshpcl-plugin{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--dp-line);border-radius:9px}
.dshpcl-plugin-main{min-width:0;flex:1}
.dshpcl-plugin-name{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshpcl-plugin-meta{font-size:12px;color:var(--dsw-alias-label-secondary);word-break:break-all}
.dshpcl-plugin-actions{display:flex;gap:6px;flex-shrink:0;align-items:center}
.dshpcl-switch{display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;color:var(--dsw-alias-label-secondary)}
.dshpcl-switch input{width:16px;height:16px;accent-color:var(--dp-accent)}
.dshpcl-market-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.dshpcl-input{flex:1;min-width:180px;min-height:34px;padding:6px 10px;border-radius:8px;border:1px solid var(--dp-line);
  background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit}
.dshpcl-market-list{display:flex;flex-direction:column;gap:8px}
.dshpcl-market-item{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid var(--dp-line);border-radius:9px}
.dshpcl-market-main{min-width:0;flex:1}
.dshpcl-market-title{display:flex;align-items:center;gap:8px}
.dshpcl-market-title strong{font-size:13px}
.dshpcl-market-desc{font-size:12px;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dshpcl-tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px}
.dshpcl-pre{margin:0;padding:12px;border-radius:9px;background:var(--dp-soft);font:12px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace;
  white-space:pre-wrap;word-break:break-all;max-height:420px;overflow:auto}
.dshpcl-alert{display:flex;align-items:flex-start;gap:8px;padding:9px 12px;border-radius:9px;font-size:13px;margin-bottom:10px;
  border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,transparent);color:var(--dsw-alias-state-error-primary);
  background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.dshpcl-alert.ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 40%,transparent);color:var(--dsw-alias-state-success-primary);
  background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 8%,transparent)}
.dshpcl-muted{color:var(--dsw-alias-label-secondary);font-size:12px}
.dshpcl-overlay{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(16,20,30,.38)}
/* 进度浮窗：右下角，不挡操作；最小化后只剩一条 */
.dshpcl-progress{position:fixed;right:20px;bottom:20px;z-index:1300;width:min(360px,calc(100vw - 40px));
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dp-line);border-radius:12px;
  box-shadow:0 10px 30px rgba(0,0,0,.18);padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.dshpcl-progress-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dshpcl-progress-title{font-size:13px;font-weight:650;color:var(--dsw-alias-label-primary)}
.dshpcl-progress-min{border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;
  font:inherit;font-size:16px;line-height:1;padding:2px 8px;border-radius:6px}
.dshpcl-progress-min:hover{background:var(--dsw-alias-bg-layer-2)}
.dshpcl-progress-track{height:8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.dshpcl-progress-fill{height:100%;border-radius:999px;background:var(--dp-accent);transition:width .3s ease}
.dshpcl-progress-fill.indeterminate{width:35%;animation:dshpcl-slide 1.1s ease-in-out infinite}
@keyframes dshpcl-slide{0%{margin-left:-35%}100%{margin-left:100%}}
.dshpcl-progress-meta{font-size:12px;color:var(--dsw-alias-label-secondary);display:flex;justify-content:space-between;gap:8px}
.dshpcl-dialog{width:min(420px,100%);display:flex;flex-direction:column;gap:10px;padding:18px 18px 14px;border-radius:12px;
  border:1px solid var(--dp-line);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1));box-shadow:0 18px 60px rgba(0,0,0,.28)}
.dshpcl-dialog h2{font-size:16px;font-weight:650}
.dshpcl-dialog-message{font-size:13px;color:var(--dsw-alias-label-secondary);line-height:1.6;word-break:break-all}
.dshpcl-dialog .dshpcl-input{min-height:36px}
.dshpcl-choices{display:flex;flex-direction:column;gap:8px;max-height:340px;overflow:auto;margin-top:4px}
.dshpcl-choice{display:flex;flex-direction:column;gap:2px;text-align:left;padding:10px 12px;border-radius:9px;border:1px solid var(--dp-line);
  background:transparent;color:inherit;font:inherit;cursor:pointer}
.dshpcl-choice:hover{background:var(--dp-soft)}
.dshpcl-choice-label{font-weight:600;font-size:13px}
.dshpcl-choice-desc{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.5}
.dshpcl-pack-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;margin-top:10px}
.dshpcl-check-line{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.5;cursor:pointer}
.dshpcl-check-line input{margin-top:2px;width:15px;height:15px;accent-color:var(--dp-accent);flex-shrink:0}
.dshpcl-pack-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;align-items:center}
.dshpcl-file{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dshpcl-secret-form{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.dshpcl-secret-form .dshpcl-input{flex:1;min-width:160px}
.dshpcl-secret-form .dshpcl-btn{flex-shrink:0}
.dshpcl-dialog-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
.dshpcl-sep{height:1px;background:var(--dp-line);margin:2px 0}
@media (max-width:860px){
  .dshpcl-layout{grid-template-columns:1fr;grid-template-rows:minmax(140px,32%) minmax(0,1fr)}
  .dshpcl-root{padding:10px 12px 0}
}
`

    // ------------------------------------------------------------------ 小件
    function Icon({ name, size }) {
      const edge = size || 16
      const paths = {
        box: ['M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z', 'M3 7.5 12 12l9-4.5M12 12v9'],
        play: ['m9 6 9 6-9 6z'],
        stop: ['M7 7h10v10H7z'],
        plus: ['M12 5v14M5 12h14'],
        refresh: ['M20 7a9 9 0 1 0 1 8', 'M20 2v5h-5'],
        trash: ['M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6'],
        folder: ['M3 5h7l2 3h9v12H3z'],
        search: ['M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15Z', 'm16 16 5 5'],
        check: ['m5 12 4 4L19 6'],
        x: ['m6 6 12 12M18 6 6 18'],
        link: ['M14 3h7v7m0-7L10 14', 'M10 3H3v18h18v-7'],
        download: ['M12 3v12m-5-5 5 5 5-5', 'M4 16v5h16v-5'],
        upload: ['M12 16V4m-5 5 5-5 5 5', 'M4 16v5h16v-5'],
      }
      const d = paths[name] || paths.box
      return h(
        'svg',
        {
          width: edge,
          height: edge,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          focusable: false,
        },
        d.map((item, index) => h('path', { key: index, d: item })),
      )
    }

    function Btn({ children, icon, variant, small, ...props }) {
      return h(
        'button',
        {
          type: 'button',
          ...props,
          className: 'dshpcl-btn' + (variant ? ' ' + variant : '') + (small ? ' small' : ''),
        },
        icon ? h(Icon, { name: icon, size: small ? 13 : 15 }) : null,
        children,
      )
    }

    function Badge({ tone, children }) {
      return h('span', { className: 'dshpcl-badge' + (tone ? ' ' + tone : '') }, children)
    }

    function runtimeLabel(runtime) {
      if (runtime === null || runtime === undefined) return { text: translate('stopped'), tone: '' }
      const status = runtime.status
      if (status === 'running') return { text: translate('running'), tone: 'ok' }
      if (status === 'starting') return { text: translate('starting'), tone: 'live' }
      if (status === 'failed') return { text: translate('failed'), tone: 'bad' }
      return { text: translate('stopped'), tone: '' }
    }

    // ------------------------------------------------------------------ 对话框
    // 宿主（Electron / 浏览器沙箱）不保证 window.prompt、window.confirm 可用，
    // 所以新建 / 改名 / 删除一律走自绘对话框。
    function Dialog({ state, onCancel, onConfirm }) {
      const [text, setText] = useState(state.value || '')
      const inputRef = useRef(null)

      useEffect(() => {
        if (inputRef.current !== null) {
          inputRef.current.focus()
          if (typeof inputRef.current.select === 'function') inputRef.current.select()
        }
      }, [])

      const withInput = state.kind !== 'delete'
      const disabled = withInput && text.trim() === ''
      const submit = () => {
        if (disabled) return
        onConfirm(withInput ? text.trim() : '')
      }

      return h(
        'div',
        {
          className: 'dshpcl-overlay',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) onCancel()
          },
        },
        h(
          'div',
          {
            className: 'dshpcl-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            onKeyDown: (event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                onCancel()
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                submit()
              }
            },
          },
          h('h2', null, state.title),
          state.message ? h('p', { className: 'dshpcl-dialog-message' }, state.message) : null,
          withInput
            ? h('input', {
                ref: inputRef,
                className: 'dshpcl-input',
                value: text,
                placeholder: state.placeholder || '',
                onChange: (event) => setText(event.target.value),
              })
            : null,
          h(
            'div',
            { className: 'dshpcl-dialog-actions' },
            h(Btn, { onClick: onCancel }, translate('cancel')),
            h(Btn, { variant: state.danger ? 'danger' : 'primary', disabled, onClick: submit }, state.confirmText || translate('confirm')),
          ),
        ),
      )
    }

    function ChoiceDialog({ state, onCancel, onPick }) {
      return h(
        'div',
        {
          className: 'dshpcl-overlay',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) onCancel()
          },
        },
        h(
          'div',
          {
            className: 'dshpcl-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            onKeyDown: (event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                onCancel()
              }
            },
          },
          h('h2', null, state.title),
          state.message ? h('p', { className: 'dshpcl-dialog-message' }, state.message) : null,
          h(
            'div',
            { className: 'dshpcl-choices' },
            state.options.map((option) =>
              h(
                'button',
                {
                  key: option.id,
                  type: 'button',
                  className: 'dshpcl-choice',
                  onClick: () => onPick(option),
                },
                h('span', { className: 'dshpcl-choice-label' }, option.label),
                option.description ? h('span', { className: 'dshpcl-choice-desc' }, option.description) : null,
              ),
            ),
          ),
          h('div', { className: 'dshpcl-dialog-actions' }, h(Btn, { onClick: onCancel }, translate('cancel'))),
        ),
      )
    }

    // ------------------------------------------------------------------ 数据
    function useSaves(onError) {
      const [saves, setSaves] = useState([])
      const [dir, setDir] = useState('')
      const [loading, setLoading] = useState(true)

      const reload = useCallback(async () => {
        try {
          const data = await getJson('/dsh-encapsulation/saves')
          setSaves(data.saves || [])
          setDir(data.dir || '')
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setLoading(false)
        }
      }, [onError])

      useEffect(() => {
        let alive = true
        const tick = async () => {
          if (!alive) return
          if (typeof document !== 'undefined' && document.hidden) return
          await reload()
        }
        tick()
        const timer = setInterval(tick, 15000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [reload])

      return { saves, dir, loading, reload, setSaves }
    }

    function useSaveDetail(saveId, onError) {
      const [detail, setDetail] = useState(null)
      const [loading, setLoading] = useState(false)

      const reload = useCallback(async () => {
        if (!saveId) {
          setDetail(null)
          return
        }
        setLoading(true)
        try {
          const data = await getJson('/dsh-encapsulation/save?id=' + encodeURIComponent(saveId))
          setDetail(data)
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setLoading(false)
        }
      }, [saveId, onError])

      useEffect(() => {
        let alive = true
        if (!saveId) {
          setDetail(null)
          return () => {
            alive = false
          }
        }
        setLoading(true)
        getJson('/dsh-encapsulation/save?id=' + encodeURIComponent(saveId))
          .then((data) => {
            if (alive) setDetail(data)
          })
          .catch((error) => {
            if (alive) onError(error instanceof Error ? error.message : String(error))
          })
          .finally(() => {
            if (alive) setLoading(false)
          })
        return () => {
          alive = false
        }
      }, [saveId, onError])

      return { detail, loading, reload, setDetail }
    }

    // ------------------------------------------------------------------ 面板
    function OverviewPane({ detail }) {
      const save = detail.save
      const runtime = save.runtime
      const harness = save.harnessInfo
      return h(
        'div',
        { className: 'dshpcl-pane' },
        h(
          'div',
          { className: 'dshpcl-card' },
          h('h3', null, translate('isolation')),
          h(
            'div',
            { className: 'dshpcl-checks' },
            (save.checks || []).map((check) =>
              h(
                'div',
                { className: 'dshpcl-check', key: check.key },
                h('span', { className: 'dshpcl-check-icon' + (check.ok ? '' : ' bad') }, check.ok ? '✓' : '!'),
                h(
                  'div',
                  { className: 'dshpcl-check-body' },
                  h('div', { className: 'dshpcl-check-label' }, check.label),
                  h('div', { className: 'dshpcl-check-detail' }, check.detail || ''),
                ),
              ),
            ),
          ),
        ),
        h(
          'div',
          { className: 'dshpcl-card' },
          h('h3', null, translate('runtime')),
          h(
            'dl',
            { className: 'dshpcl-kv' },
            h('dt', null, translate('packageName')),
            h('dd', null, harness === null ? '—' : harness.packageName + '@' + harness.version),
            h('dt', null, translate('entry')),
            h('dd', null, harness === null ? '—' : harness.entry || '—'),
            h('dt', null, translate('dshHome')),
            h('dd', null, harness === null ? '—' : harness.dshHome || '—'),
            h('dt', null, translate('workspace')),
            h('dd', null, save.isolation.workspace),
            h('dt', null, translate('port')),
            h('dd', null, runtime && runtime.port ? String(runtime.port) : save.isolation.port),
            h('dt', null, translate('pid')),
            h('dd', null, runtime && runtime.pid ? String(runtime.pid) : '—'),
          ),
        ),
        h(
          'div',
          { className: 'dshpcl-card' },
          h('h3', null, translate('env')),
          h('pre', { className: 'dshpcl-pre' }, JSON.stringify(save.env, null, 2)),
        ),
        save.note
          ? h(
              'div',
              { className: 'dshpcl-card' },
              h('h3', null, translate('note')),
              h('div', { className: 'dshpcl-muted', style: { fontSize: '13px' } }, save.note),
            )
          : null,
      )
    }

    function PackPane({ detail, onError, onNotify, onChanged }) {
      const saveId = detail.save.id
      const [include, setInclude] = useState({ runtime: false, deps: false, sessions: false, secrets: false })
      const [busy, setBusy] = useState('')
      const [exported, setExported] = useState(null)
      const [imported, setImported] = useState(null)
      const [packs, setPacks] = useState([])
      const [manualPath, setManualPath] = useState('')
      // 导出目录：留空 = 默认（savesDir/exports）
      const [packOutDir, setPackOutDir] = useState('')
      // 自定义文件名：留空 = 存档包-存档名-时间戳
      const [saveFileName, setSaveFileName] = useState('')
      const fileRef = useRef(null)

      const loadPacks = useCallback(async () => {
        try {
          const data = await getJson('/dsh-encapsulation/pack/list')
          setPacks(data.packs || [])
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        }
      }, [onError])

      useEffect(() => {
        loadPacks()
      }, [loadPacks])

      const toggle = (key) => setInclude((current) => ({ ...current, [key]: !current[key] }))

      const doExport = async () => {
        setBusy('export')
        try {
          const payload = {
            id: saveId,
            includeRuntime: include.runtime,
            includeDeps: include.deps,
            includeSessions: include.sessions,
            includeSecrets: include.secrets,
          }
          // 导出目录：留空走默认（savesDir/exports）
          if (typeof packOutDir === 'string' && packOutDir.trim() !== '') payload.outDir = packOutDir.trim()
          // 自定义文件名：留空由后端生成（存档包-存档名-时间戳）
          if (typeof saveFileName === 'string' && saveFileName.trim() !== '') payload.fileName = saveFileName.trim()
          const data = await postJson('/dsh-encapsulation/pack/export', payload)
          setExported(data)
          onNotify(translate('packExported') + '：' + data.name)
          await loadPacks()
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      const runImport = async (payload) => {
        setBusy('import')
        try {
          const data = await postJson('/dsh-encapsulation/pack/import', payload)
          setImported(data)
          onNotify(translate('packImported') + '：' + data.name)
          if (typeof onChanged === 'function') await onChanged()
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      const doImportFile = () => {
        const node = fileRef.current
        if (node === null || node.files === null || node.files.length === 0) {
          onError('先选择一个 .zip 封包')
          return
        }
        const file = node.files[0]
        if (file.size > 200 * 1024 * 1024) {
          onError('封包太大（超过 200 MB），请放到 saves/exports 下用路径导入')
          return
        }
        const reader = new FileReader()
        reader.onload = () => {
          const result = String(reader.result || '')
          const base64 = result.indexOf(',') >= 0 ? result.slice(result.indexOf(',') + 1) : result
          runImport({ fileName: file.name, dataBase64: base64 })
        }
        reader.onerror = () => onError('读取文件失败')
        reader.readAsDataURL(file)
      }

      const bytesText = (value) => {
        const size = Number(value || 0)
        if (size >= 1024 * 1024) return (size / 1024 / 1024).toFixed(1) + ' MB'
        if (size >= 1024) return Math.round(size / 1024) + ' KB'
        return size + ' B'
      }

      return h(
        'div',
        { className: 'dshpcl-pane' },
        h(
          'div',
          { className: 'dshpcl-card' },
          h('h3', null, translate('exportPack')),
          h('div', { className: 'dshpcl-muted' }, translate('packHint')),
          h(
            'div',
            { className: 'dshpcl-pack-grid' },
            [
              ['runtime', translate('packRuntime')],
              ['deps', translate('packDeps')],
              ['sessions', translate('packSessions')],
              ['secrets', translate('packSecrets')],
            ].map(([key, label]) =>
              h(
                'label',
                { className: 'dshpcl-check-line', key },
                h('input', { type: 'checkbox', checked: include[key], onChange: () => toggle(key) }),
                h('span', null, label),
              ),
            ),
          ),
          h('div', { className: 'dshpcl-muted', style: { marginTop: '10px', fontSize: '12px' } }, translate('mainFileNameHint')),
          h('input', {
            className: 'dshpcl-input',
            placeholder: translate('saveFileNamePlaceholder'),
            value: saveFileName,
            onChange: (event) => setSaveFileName(event.target.value),
          }),
          h('div', { className: 'dshpcl-muted', style: { marginTop: '10px', fontSize: '12px' } }, translate('mainOutDirHint')),
          h('input', {
            className: 'dshpcl-input',
            placeholder: translate('mainOutDirPlaceholder'),
            value: packOutDir,
            onChange: (event) => setPackOutDir(event.target.value),
          }),
          h(
            'div',
            { className: 'dshpcl-pack-actions' },
            h(Btn, { variant: 'primary', icon: 'download', disabled: busy !== '', onClick: doExport }, translate('exportPack')),
            exported ? h('span', { className: 'dshpcl-file' }, exported.name + ' · ' + bytesText(exported.bytes)) : null,
          ),
        ),
        h(
          'div',
          { className: 'dshpcl-card' },
          h('h3', null, translate('importPack')),
          h(
            'div',
            { className: 'dshpcl-pack-actions' },
            h('input', {
              ref: fileRef,
              type: 'file',
              accept: '.zip,.tar.gz,.tgz',
              className: 'dshpcl-file',
              title: translate('packChooseFile'),
            }),
            h(Btn, { icon: 'upload', disabled: busy !== '', onClick: doImportFile }, translate('importPack')),
          ),
          h(
            'div',
            { className: 'dshpcl-secret-form' },
            h('input', {
              className: 'dshpcl-input',
              placeholder: translate('packServerPath'),
              value: manualPath,
              onChange: (event) => setManualPath(event.target.value),
            }),
            h(
              Btn,
              {
                disabled: busy !== '' || manualPath.trim() === '',
                onClick: () => runImport({ path: manualPath.trim() }),
              },
              translate('importPack'),
            ),
          ),
          imported
            ? h(
                'div',
                { className: 'dshpcl-muted' },
                translate('packImported') + '：' + imported.name + '（' + imported.id + '）' + (imported.hasRuntime ? '' : ' · 不含运行时'),
              )
            : null,
        ),
        h(
          'div',
          { className: 'dshpcl-card' },
          h('h3', null, translate('packListTitle')),
          packs.length === 0
            ? h('div', { className: 'dshpcl-muted' }, translate('packNoPacks'))
            : h(
                'div',
                { className: 'dshpcl-plugins' },
                packs.map((pack) =>
                  h(
                    'div',
                    { className: 'dshpcl-plugin', key: pack.file },
                    h(
                      'div',
                      { className: 'dshpcl-plugin-main' },
                      h('div', { className: 'dshpcl-plugin-name' }, pack.name),
                      h('div', { className: 'dshpcl-plugin-meta' }, bytesText(pack.bytes) + ' · ' + pack.modifiedAt),
                    ),
                    h(
                      'div',
                      { className: 'dshpcl-plugin-actions' },
                      h(Btn, { small: true, onClick: () => setManualPath('exports/' + pack.name) }, '填入路径'),
                    ),
                  ),
                ),
              ),
        ),
      )
    }

    function SecretsPane({ detail, onError, onNotify }) {
      const saveId = detail.save.id
      const [rows, setRows] = useState([])
      const [ref, setRef] = useState('DEEPSEEK_API_KEY')
      const [value, setValue] = useState('')
      const [busy, setBusy] = useState(false)
      const [loading, setLoading] = useState(false)

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const data = await getJson('/dsh-encapsulation/secrets?id=' + encodeURIComponent(saveId))
          setRows(data.refs || [])
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setLoading(false)
        }
      }, [saveId, onError])

      useEffect(() => {
        load()
      }, [load])

      const save = async () => {
        const name = ref.trim()
        const secret = value.trim()
        if (name === '' || secret === '') return
        setBusy(true)
        try {
          await postJson('/dsh-encapsulation/secrets/set', { id: saveId, ref: name, value: secret })
          setValue('')
          onNotify('已保存 ' + name + '（运行中的实例要重启才生效）')
          await load()
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }

      const clear = async (name) => {
        setBusy(true)
        try {
          await postJson('/dsh-encapsulation/secrets/unset', { id: saveId, ref: name })
          onNotify('已清除 ' + name)
          await load()
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        { className: 'dshpcl-pane' },
        h(
          'div',
          { className: 'dshpcl-card' },
          h('h3', null, translate('secrets')),
          h('div', { className: 'dshpcl-muted' }, translate('secretHint')),
          h(
            'div',
            { className: 'dshpcl-secret-form' },
            h('input', {
              className: 'dshpcl-input',
              value: ref,
              placeholder: 'DEEPSEEK_API_KEY',
              onChange: (event) => setRef(event.target.value),
            }),
            h('input', {
              className: 'dshpcl-input',
              type: 'password',
              value,
              placeholder: 'sk-...',
              onChange: (event) => setValue(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') save()
              },
            }),
            h(Btn, { variant: 'primary', disabled: busy || value.trim() === '', onClick: save }, translate('saveSecret')),
            h(Btn, { icon: 'refresh', disabled: loading, onClick: load }, translate('refresh')),
          ),
        ),
        rows.length === 0
          ? h('div', { className: 'dshpcl-empty' }, h('strong', null, translate('noSecrets')))
          : h(
              'div',
              { className: 'dshpcl-plugins' },
              rows.map((row) =>
                h(
                  'div',
                  { className: 'dshpcl-plugin', key: row.ref },
                  h(
                    'div',
                    { className: 'dshpcl-plugin-main' },
                    h('div', { className: 'dshpcl-plugin-name' }, row.ref),
                    h('div', { className: 'dshpcl-plugin-meta' }, row.masked || '(空)'),
                  ),
                  h(
                    'div',
                    { className: 'dshpcl-plugin-actions' },
                    h(Btn, { small: true, variant: 'danger', disabled: busy, onClick: () => clear(row.ref) }, translate('clear')),
                  ),
                ),
              ),
            ),
      )
    }

    function PluginsPane({ detail, onChanged, onError }) {
      const plugins = detail.plugins || []
      const [busy, setBusy] = useState('')

      const toggle = async (plugin, enabled) => {
        setBusy(plugin.id)
        try {
          await postJson('/dsh-encapsulation/plugins/toggle', { id: detail.save.id, pluginId: plugin.id, enabled })
          await onChanged()
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      const remove = async (plugin) => {
        setBusy(plugin.id)
        try {
          await postJson('/dsh-encapsulation/plugins/remove', { id: detail.save.id, pluginId: plugin.id })
          await onChanged()
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      if (plugins.length === 0) {
        return h('div', { className: 'dshpcl-pane' }, h('div', { className: 'dshpcl-empty' }, h('strong', null, translate('noPlugins'))))
      }

      return h(
        'div',
        { className: 'dshpcl-pane' },
        h(
          'div',
          { className: 'dshpcl-plugins' },
          plugins.map((plugin) =>
            h(
              'div',
              { className: 'dshpcl-plugin', key: plugin.id },
              h(
                'div',
                { className: 'dshpcl-plugin-main' },
                h('div', { className: 'dshpcl-plugin-name' }, plugin.displayName || plugin.id),
                h(
                  'div',
                  { className: 'dshpcl-plugin-meta' },
                  plugin.id + ' · ' + plugin.version + (plugin.kind ? ' · ' + plugin.kind : '') + (plugin.spec ? ' · ' + plugin.spec : ''),
                ),
              ),
              h(
                'div',
                { className: 'dshpcl-plugin-actions' },
                h(
                  'label',
                  { className: 'dshpcl-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: plugin.enabled === true,
                    disabled: busy === plugin.id,
                    onChange: (event) => toggle(plugin, event.target.checked),
                  }),
                  plugin.enabled ? translate('enabled') : translate('disabled'),
                ),
                h(Btn, { small: true, variant: 'danger', icon: 'trash', disabled: busy === plugin.id, onClick: () => remove(plugin) }, translate('remove')),
              ),
            ),
          ),
        ),
      )
    }

    function MarketPane({ detail, saves, onChanged, onError, onNotify, onOpenMarket }) {
      const [query, setQuery] = useState('')
      const [rows, setRows] = useState([])
      const [source, setSource] = useState('')
      const [fetchedAt, setFetchedAt] = useState('')
      const [loading, setLoading] = useState(false)
      const [busy, setBusy] = useState('')
      const [ask, setAsk] = useState(null)
      const installed = useMemo(() => new Set((detail.plugins || []).map((item) => item.id)), [detail.plugins])

      const load = useCallback(
        async (refresh) => {
          setLoading(true)
          try {
            const data = await getJson('/dsh-encapsulation/market?query=' + encodeURIComponent(query) + (refresh ? '&refresh=1' : ''))
            setRows(data.plugins || [])
            setSource(data.source || '')
            setFetchedAt(data.fetchedAt || '')
          } catch (error) {
            onError(error instanceof Error ? error.message : String(error))
          } finally {
            setLoading(false)
          }
        },
        [query, onError],
      )

      useEffect(() => {
        load(false)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      const installTo = async (target, saveId) => {
        const plugin = ask.plugin
        setAsk(null)
        setBusy(plugin.name)
        try {
          const data = await postJson('/dsh-encapsulation/install', {
            target,
            saveId,
            spec: plugin.spec,
            name: plugin.name,
            pluginId: plugin.name,
            version: plugin.latest,
            displayName: plugin.title,
            source: plugin.repositoryUrl,
          })
          if (data.target === 'harness') {
            const result = data.result || {}
            const code = result.error && result.error.code
            if (code === 'already-installed') onNotify('主 Harness 里已经装过 ' + plugin.name)
            else if (result.application === 'failed') onError('安装未完成：' + (code || '未知原因'))
            else onNotify('已装到主 Harness：' + plugin.name + (result.application ? '（' + result.application + '）' : ''))
          } else {
            onNotify('已装进存档「' + (data.saveName || saveId) + '」：' + (data.installedPackage || data.saveId) + '（重启该存档实例后生效）')
          }
          await onChanged()
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      const pick = (option) => {
        if (ask.stage === 'target') {
          if (option.id === 'harness') {
            installTo('harness')
            return
          }
          // 防止套娃：这份插件自己只能装主 Harness
          if (ask.plugin.name === 'dsh-encapsulation') {
            setAsk(null)
            onError('dsh-encapsulation 是当前插件本身，不能装进存档（会套娃）；要装请选「主 Harness」')
            return
          }
          setAsk({ stage: 'save', plugin: ask.plugin })
          return
        }
        installTo('save', option.id)
      }

      const saveOptions = (saves || []).map((row) => ({
        id: row.id,
        label: row.name,
        description: (row.harness || 'no runtime') + ' · ' + (row.pluginsSummary ? row.pluginsSummary.total + ' 个插件' : '0 个插件'),
      }))

      const dialog = ask
        ? h(ChoiceDialog, {
            key: ask.stage + ':' + ask.plugin.name,
            state:
              ask.stage === 'target'
                ? {
                    title: translate('installTargetTitle'),
                    message: ask.plugin.title + ' · ' + ask.plugin.name + '\n' + translate('installTargetHint'),
                    options: [
                      { id: 'harness', label: translate('installToHarness'), description: translate('installToHarnessDesc') },
                      { id: 'save', label: translate('installToSave'), description: translate('installToSaveDesc') },
                    ],
                  }
                : {
                    title: translate('pickSaveTitle'),
                    message: ask.plugin.title + ' · ' + ask.plugin.name,
                    options: saveOptions,
                  },
            onCancel: () => setAsk(null),
            onPick: pick,
          })
        : null

      return h(
        'div',
        { className: 'dshpcl-pane' },
        dialog,
        h(
          'div',
          { className: 'dshpcl-market-bar' },
          h('input', {
            className: 'dshpcl-input',
            placeholder: translate('search'),
            value: query,
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') load(false)
            },
          }),
          h(Btn, { icon: 'search', disabled: loading, onClick: () => load(false) }, translate('searchBtn')),
          h(Btn, { icon: 'refresh', disabled: loading, onClick: () => load(true) }, translate('refresh')),
          onOpenMarket ? h(Btn, { icon: 'link', onClick: onOpenMarket }, translate('openMarket')) : null,
        ),
        h(
          'div',
          { className: 'dshpcl-muted' },
          (source === 'live' ? translate('marketSourceLive') : translate('marketSourceCache')) + (fetchedAt ? ' · ' + fetchedAt : '') + ' · ' + rows.length,
        ),
        h(
          'div',
          { className: 'dshpcl-market-list' },
          rows.map((plugin) =>
            h(
              'div',
              { className: 'dshpcl-market-item', key: plugin.name },
              h(
                'div',
                { className: 'dshpcl-market-main' },
                h(
                  'div',
                  { className: 'dshpcl-market-title' },
                  h('strong', null, plugin.title || plugin.name),
                  h(Badge, { tone: 'live' }, 'v' + plugin.latest),
                  plugin.author ? h('span', { className: 'dshpcl-muted' }, plugin.author) : null,
                ),
                h('div', { className: 'dshpcl-market-desc' }, plugin.description || plugin.name),
                plugin.tags && plugin.tags.length
                  ? h(
                      'div',
                      { className: 'dshpcl-tags' },
                      plugin.tags.map((tag) => h(Badge, { key: tag }, tag)),
                    )
                  : null,
              ),
              h(
                'div',
                { className: 'dshpcl-plugin-actions' },
                installed.has(plugin.name)
                  ? h(Badge, { tone: 'ok' }, translate('installed'))
                  : h(Btn, { small: true, icon: 'plus', disabled: busy === plugin.name, onClick: () => setAsk({ stage: 'target', plugin }) }, translate('install')),
              ),
            ),
          ),
        ),
      )
    }

    function LogsPane({ detail, onError }) {
      const [text, setText] = useState(detail.logTail || '')
      const [live, setLive] = useState(false)
      const [loading, setLoading] = useState(false)

      const load = useCallback(async () => {
        setLoading(true)
        try {
          const data = await getJson('/dsh-encapsulation/log?id=' + encodeURIComponent(detail.save.id))
          setText(data.text || '')
          setLive(data.live === true)
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setLoading(false)
        }
      }, [detail.save.id, onError])

      return h(
        'div',
        { className: 'dshpcl-pane' },
        h(
          'div',
          { className: 'dshpcl-market-bar' },
          h(Btn, { icon: 'refresh', disabled: loading, onClick: load }, translate('refresh')),
          live ? h(Badge, { tone: 'live' }, 'live') : null,
        ),
        text === ''
          ? h('div', { className: 'dshpcl-empty' }, h('strong', null, translate('noLogs')))
          : h('pre', { className: 'dshpcl-pre' }, text),
      )
    }

    function SaveDetail({ detail, saves, onReload, onError, onNotify, onAskRename, onAskDelete, onOpenMarket, onAskInstallRuntime }) {
      const [tab, setTab] = useState('overview')
      const [busy, setBusy] = useState('')
      const save = detail.save
      const runtime = save.runtime
      const label = runtimeLabel(runtime)
      // 主 Harness 是虚拟条目：不落盘、不能启停/改名/删除，只保留「刷新」和「封包」。
      const isMain = save.kind === 'main'
      // 打包弹窗：插件声明默认全选（用户可取消），插件数据默认全不选，凭据默认不带。
      const [showPack, setShowPack] = useState(false)
      // 是否把用户数据（profiles / sessions / 凭据）一起打进包。
      // 关掉 = 只打程序本体（约 387 MB），相当于原来那个单独的「封包」按钮。
      const [withUserData, setWithUserData] = useState(true)
      const [pickedDeps, setPickedDeps] = useState({})
      const [pickedData, setPickedData] = useState({})
      const [includeSecrets, setIncludeSecrets] = useState(false)
      // 导出目录：留空 = 默认（savesDir/exports）
      const [outDir, setOutDir] = useState('')
      // 自定义文件名：留空 = 用户harness-版本-时间戳
      const [packFileName, setPackFileName] = useState('')

      // 版本更新：进入主 Harness 详情时自动检查。updateInfo === null 表示还在检查；
      // ok:false 表示检查失败（可点击按钮重试）；只有 updateAvailable === true 才可点击。
      const [updateInfo, setUpdateInfo] = useState(null)
      const [updateChecking, setUpdateChecking] = useState(false)
      const [showUpdate, setShowUpdate] = useState(false)

      const loadUpdateInfo = useCallback(
        async (refresh) => {
          if (!isMain) return
          setUpdateChecking(true)
          try {
            const data = await getJson('/dsh-encapsulation/main-harness/update-info' + (refresh ? '?refresh=1' : ''))
            setUpdateInfo(data)
          } catch (error) {
            setUpdateInfo({ ok: false, error: error instanceof Error ? error.message : String(error) })
          } finally {
            setUpdateChecking(false)
          }
        },
        [isMain],
      )

      useEffect(() => {
        setUpdateInfo(null)
        if (isMain) loadUpdateInfo(false)
      }, [isMain, save.id, loadUpdateInfo])

      const doUpdate = async () => {
        setShowUpdate(false)
        setBusy('update')
        try {
          // 更新是后台任务：POST 立即返回 { started: true }，下载/校验/关插件/启动安装器的
          // 结果与进度都从 /progress 轮询里拿（长请求会被浏览器或代理掐断成 Failed to fetch）。
          const data = await postJson('/dsh-encapsulation/main-harness/update', { confirm: true })
          if (data.upToDate === true) onNotify(translate('updateAlreadyLatestNotice'))
        } catch (error) {
          onError(error && error.message ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      // 打开弹窗前把插件声明初始化为「全选」
      useEffect(() => {
        if (!isMain) return
        const next = {}
        for (const dep of save.declaredPlugins || []) next[dep.id] = true
        setPickedDeps(next)
      }, [isMain, save.id])

      useEffect(() => {
        setTab('overview')
      }, [save.id])

      // 主 Harness 的「封包」= 导出整套 DSH 安装（Electron 应用，约 1 GB / 30 秒）。
      // 和存档封包不是一回事：那个导的是 node 运行时，跨平台可还原。
      // includeUserData=true 时连 profile / 会话一起打；插件数据按勾选、凭据按开关。
      // 进度浮窗：打包/导入时显示，点「-」收起成一条，任务照常进行
      const [progress, setProgress] = useState(null)
      const [progressMin, setProgressMin] = useState(false)

      // 常驻轮询进度（500ms 一次本地请求，开销可忽略）。
      // 不用 busy 触发的原因：存档的「导入封包」在 PackPane 里，它有自己的 busy，
      // SaveDetail 感知不到；常驻轮询才能覆盖所有触发来源。
      // 版本更新（kind:'update'）的最终结果也在这里拿：done → 通知 + 刷新；error → 顶部错误条。
      // handledUpdateRef 记住已处理过的「startedAt:phase」，避免 500ms 轮询把同一条通知弹多次。
      const handledUpdateRef = useRef('')
      const handledMainPackRef = useRef('')
      const updateHooks = useRef({})
      updateHooks.current = { onError, onNotify, onReload, loadUpdateInfo }
      useEffect(() => {
        const timer = setInterval(async () => {
          try {
            const data = await getJson('/dsh-encapsulation/progress')
            const state = data && data.progress
            if (state === null || state === undefined) return
            if (state.phase === 'packing' || state.phase === 'importing' || state.phase === 'updating' || state.phase === 'done' || state.phase === 'error') {
              setProgress(state)
            }
            if (state.kind === 'update' && (state.phase === 'done' || state.phase === 'error')) {
              const key = String(state.startedAt || '') + ':' + state.phase
              if (handledUpdateRef.current === key) return
              handledUpdateRef.current = key
              const api = updateHooks.current
              const result = state.result || {}
              if (state.phase === 'error') {
                if (api.onError) api.onError(state.error || result.error || translate('updateCheckFailed'))
              } else if (result.upToDate === true) {
                if (api.onNotify) api.onNotify(translate('updateAlreadyLatestNotice'))
              } else {
                const guard = result.pluginsGuard
                const offCount =
                  guard && guard.changed === true
                    ? (Array.isArray(guard.bundles) ? guard.bundles.length : 0) + (Array.isArray(guard.entries) ? guard.entries.length : 0)
                    : 0
                if (api.onNotify) {
                  api.onNotify(
                    translate('updateStarted') +
                      (offCount > 0 ? ' · ' + translate('updatePluginsDisabled').replace('{n}', String(offCount)) : ''),
                  )
                }
              }
              if (api.loadUpdateInfo) api.loadUpdateInfo(true)
              if (api.onReload) api.onReload()
            }

            if (state.kind === 'main-pack' && (state.phase === 'done' || state.phase === 'error')) {
              const key = 'pack:' + String(state.startedAt || '') + ':' + state.phase
              if (handledMainPackRef.current === key) return
              handledMainPackRef.current = key
              const api = updateHooks.current
              const result = state.result || {}
              if (state.phase === 'error') {
                if (api.onError) api.onError(state.error || result.error || '打包失败')
              } else if (api.onNotify) {
                api.onNotify(translate('packExported') + '：' + (result.file || ''))
                if (Array.isArray(result.skippedUnreadable) && result.skippedUnreadable.length > 0) {
                  api.onNotify(translate('mainPackSkipped').replace('{n}', String(result.skippedUnreadable.length)))
                }
                if (result.includeUserData && result.includeSecrets) {
                  api.onNotify(translate('mainPackSecretWarn'))
                }
              }
            }
          } catch {
            /* 轮询失败就跳过这一拍 */
          }
        }, 500)
        return () => clearInterval(timer)
      }, [])

      // 完成/失败态多留 1.5 秒再收起，让用户看到结果
      useEffect(() => {
        if (progress === null || (progress.phase !== 'done' && progress.phase !== 'error')) return undefined
        const timer = setTimeout(() => {
          setProgress(null)
          setProgressMin(false)
        }, 1500)
        return () => clearTimeout(timer)
      }, [progress])

      const packMain = async (includeUserData) => {
        const tip = includeUserData ? translate('mainPackConfirm') : translate('mainPackAppOnly')
        if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm(tip)) return
        }
        setBusy('pack')
        try {
          const body = { includeUserData: includeUserData ? 'essential' : false }
          if (includeUserData) {
            // 插件声明：用户勾选的那些（默认全选）
            body.plugins = Object.keys(pickedDeps).filter((id) => pickedDeps[id])
            // 插件数据：只带勾选的；一个都没勾就不带 data
            body.dataPlugins = Object.keys(pickedData).filter((name) => pickedData[name])
            body.includeSecrets = includeSecrets === true
          }
          // 导出目录：留空走默认（savesDir/exports）
          if (outDir.trim() !== '') body.outDir = outDir.trim()
          // 自定义文件名：留空由后端生成（用户harness-版本-时间戳）
          if (packFileName.trim() !== '') body.fileName = packFileName.trim()
          // 打包是后台任务：POST 立即返回 { started: true }；完成/失败都从 /progress 轮询拿
          // （kind:'main-pack'）。整包约 1 GB，挂在同步请求上会被中间层掐断成 Failed to fetch。
          const started = await postJson('/dsh-encapsulation/main-harness/export', body)
          if (started && started.ok === true && started.started !== true && started.file) {
            // 兼容旧服务端（同步返回结果）
            onNotify(translate('packExported') + '：' + (started.file || ''))
            if (Array.isArray(started.skippedUnreadable) && started.skippedUnreadable.length > 0) {
              onNotify(translate('mainPackSkipped').replace('{n}', String(started.skippedUnreadable.length)))
            }
            if (includeUserData && started.includeSecrets) {
              onNotify(translate('mainPackSecretWarn'))
            }
          }
        } catch (error) {
          onError(error && error.message ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      const openUrl = async (url) => {
        try {
          await postJson('/dsh-encapsulation/open', { url })
          return true
        } catch {
          try {
            window.open(url, '_blank', 'noopener,noreferrer')
            return true
          } catch {
            onError('没能打开界面：' + url)
            return false
          }
        }
      }

      // 「打开」以 Host 的实时状态为准：实例已经停了就自动重新启动，
      // 不拿一个过期的端口去打开一个只会显示「重新连接中」的页面。
      const openRuntime = async () => {
        setBusy('open')
        try {
          const status = await getJson('/dsh-encapsulation/harness/status')
          const live = (status.running || []).find((item) => item.saveId === save.id)
          if (live === undefined || typeof live.url !== 'string' || live.url === '') {
            setBusy('')
            onNotify('实例不在运行，正在启动…')
            await act('start')
            return
          }
          await openUrl(live.url)
          onNotify('已打开 · ' + live.url)
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      const act = async (kind) => {
        setBusy(kind)
        try {
          if (kind === 'start') {
            const data = await postJson('/dsh-encapsulation/harness/start', { id: save.id })
            const info = data.runtime || {}
            if (info.status === 'failed') {
              onError('启动失败：' + (info.error || '看「日志」标签，入口：' + (info.logPath || '')))
            } else if (typeof info.url === 'string' && info.url !== '') {
              onNotify('已启动 · ' + info.url)
              await openUrl(info.url)
            } else {
              onNotify('运行时正在启动（端口 ' + info.port + '），稍后点「刷新」再打开')
            }
          } else if (kind === 'stop') {
            await postJson('/dsh-encapsulation/harness/stop', { id: save.id })
            onNotify('已停止 ' + save.name)
          }
          await onReload()
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      // 主 Harness 就是当前正在跑的这个 DSH，它只需要「概览」。
      // 插件和市场在 DSH 主界面本来就能看/管，从存档管理再开一个入口是重复的；
      // 封包 / API 密钥 / 日志则是存档专属（要 plugins.json、存档的 DSH_HOME 与 logs 目录），
      // 主 Harness 点进去只会报"不是存档"。
      // 版本更新按钮的状态：已是最新 → 置灰不可点；检查失败 → 可点击重试。
      const checkOk = updateInfo !== null && updateInfo.ok === true
      const updateAvailable = checkOk && updateInfo.updateAvailable === true
      const upToDate = checkOk && updateInfo.upToDate === true
      const updateFailed = updateInfo !== null && updateInfo.ok === false
      const updatingNow = progress !== null && progress.kind === 'update' && progress.phase === 'updating'
      const packingNow = progress !== null && progress.kind === 'main-pack' && progress.phase === 'packing'
      const updateDisabled = busy !== '' || updateChecking || upToDate || updatingNow || (!updateAvailable && !updateFailed)

      const tabs = [['overview', translate('overview')]]
      if (!isMain) {
        tabs.push(
          ['plugins', translate('plugins') + ' ' + (save.pluginsSummary ? save.pluginsSummary.total : 0)],
          ['market', translate('market')],
          ['pack', translate('pack')],
          ['secrets', translate('secrets')],
          ['logs', translate('logs')],
        )
      }

      return h(
        'div',
        { className: 'dshpcl-detail' },
        h(
          'div',
          { className: 'dshpcl-detail-head' },
          h(
            'div',
            { className: 'dshpcl-detail-title' },
            h('strong', null, save.name),
            h(Badge, { tone: save.isolated ? 'ok' : 'bad' }, save.isolated ? translate('ready') : save.failed + ' ' + translate('notReady')),
            h(Badge, null, save.harness || 'no runtime'),
            h(Badge, { tone: label.tone }, label.text),
          ),
          h(
            'div',
            { className: 'dshpcl-detail-path' },
            // 主 Harness 没有存档文件，改显安装目录
            save.file || (isMain && save.harnessInfo ? save.harnessInfo.installDir : ''),
          ),
          isMain ? h('div', { className: 'dshpcl-muted', style: { marginTop: '6px' } }, translate('mainOnlyHint')) : null,
          isMain && checkOk
            ? h(
                'div',
                { className: 'dshpcl-muted', 'data-dshpcl': 'update-state', style: { marginTop: '4px', fontSize: '12px' } },
                upToDate
                  ? translate('updateAlreadyLatest') + ' · v' + updateInfo.latestVersion
                  : translate('updateAvailableHint').replace('{latest}', updateInfo.latestVersion).replace('{current}', updateInfo.currentVersion),
              )
            : isMain && updateFailed
              ? h('div', { className: 'dshpcl-muted', style: { marginTop: '4px', fontSize: '12px' } }, translate('updateCheckFailed') + '：' + String(updateInfo.error || ''))
              : null,
          isMain
            ? h(
                'div',
                { className: 'dshpcl-detail-actions' },
                // 主 Harness 只保留刷新 / 版本更新 / 封包，其余（启动/停止/改名/删除/装运行时）一律不出现。
                h(Btn, { icon: 'refresh', disabled: busy !== '', onClick: () => { onReload(); loadUpdateInfo(true) } }, translate('refresh')),
                // 版本更新：是当前最新版本时 disabled（.dshpcl-btn:disabled → 半透明灰、cursor:not-allowed）。
                h(
                  Btn,
                  {
                    small: true,
                    icon: 'download',
                    disabled: updateDisabled,
                    title: upToDate
                      ? translate('updateAlreadyLatest') + ' · v' + updateInfo.latestVersion
                      : updateAvailable
                        ? translate('updateAvailableHint').replace('{latest}', updateInfo.latestVersion).replace('{current}', updateInfo.currentVersion)
                        : updateFailed
                          ? String(updateInfo.error || translate('updateCheckFailed'))
                          : '',
                    onClick: () => {
                      if (updateAvailable) setShowUpdate(true)
                      else if (updateFailed) loadUpdateInfo(true)
                    },
                  },
                  updateChecking ? translate('updateChecking') : translate('updateVersion'),
                ),
                // 只留一个封包入口：点开弹窗再选「要不要带用户数据」。
                // 之前是两个平级按钮（封包 / 封包+数据），共用 busy==='pack' 状态，
                // 点其中一个会让另一个也显示"读取中"，看起来像卡死。
                h(
                  Btn,
                  { small: true, icon: 'download', disabled: busy === 'pack' || packingNow, onClick: () => setShowPack(true) },
                  busy === 'pack' ? translate('loading') : translate('packWithData'),
                ),
              )
            : h(
                'div',
                { className: 'dshpcl-detail-actions' },
                runtime && runtime.status === 'running'
                  ? h(Btn, { variant: 'primary', icon: 'link', disabled: busy !== '', onClick: () => openRuntime() }, translate('open'))
                  : h(Btn, { variant: 'primary', icon: 'play', disabled: busy !== '' || save.harness === null, onClick: () => act('start') }, translate('start')),
                runtime && runtime.status === 'running'
                  ? h(Btn, { variant: 'danger', icon: 'stop', disabled: busy !== '', onClick: () => act('stop') }, translate('stop'))
                  : null,
                h(Btn, { icon: 'refresh', disabled: busy !== '', onClick: () => onReload() }, translate('refresh')),
                save.harness === null ? h(Btn, { small: true, icon: 'download', onClick: () => onAskInstallRuntime(save) }, translate('installRuntime')) : null,
                h(Btn, { small: true, onClick: () => onAskRename(save) }, translate('rename')),
                h(Btn, { small: true, variant: 'danger', icon: 'trash', onClick: () => onAskDelete(save) }, translate('remove')),
              ),
          isMain && showUpdate && checkOk
            ? h(
                'div',
                {
                  className: 'dshpcl-overlay',
                  onMouseDown: (event) => {
                    if (event.target === event.currentTarget) setShowUpdate(false)
                  },
                },
                h(
                  'div',
                  {
                    className: 'dshpcl-dialog',
                    style: { width: 'min(520px, 100%)' },
                    role: 'dialog',
                    'aria-modal': 'true',
                  },
                  h('h2', null, translate('updateConfirmTitle')),
                  h(
                    'div',
                    { style: { fontSize: '13px', marginBottom: '8px', fontWeight: '600' } },
                    translate('updateConfirmLead')
                      .replace('{current}', updateInfo.currentVersion)
                      .replace('{latest}', updateInfo.latestVersion),
                  ),
                  h(
                    'div',
                    { className: 'dshpcl-muted', style: { marginBottom: '8px' } },
                    translate('updateConfirmSize').replace(
                      '{mb}',
                      String(Math.max(0, Math.round((Number(updateInfo.size) || 0) / 1024 / 1024))),
                    ),
                  ),
                  h('div', { className: 'dshpcl-muted', style: { marginBottom: '12px' } }, translate('updateConfirmNote')),
                  h(
                    'div',
                    { className: 'dshpcl-dialog-actions' },
                    h(Btn, { onClick: () => setShowUpdate(false) }, translate('cancel')),
                    h(Btn, { variant: 'primary', onClick: () => doUpdate() }, translate('updateStart')),
                  ),
                ),
              )
            : null,
          isMain && showPack
            ? h(
                'div',
                {
                  className: 'dshpcl-overlay',
                  onMouseDown: (event) => {
                    if (event.target === event.currentTarget) setShowPack(false)
                  },
                },
                h(
                  'div',
                  {
                    className: 'dshpcl-dialog',
                    style: { width: 'min(620px, 100%)', maxHeight: '82vh', overflow: 'auto' },
                    role: 'dialog',
                    'aria-modal': 'true',
                  },
                  h('h2', null, translate('mainPackTitle')),

                  // ── 总开关：要不要带用户数据 ──
                  h(
                    'label',
                    { style: { display: 'flex', alignItems: 'center', gap: '8px', margin: '2px 0 4px', fontSize: '13px', fontWeight: '600' } },
                    h('input', {
                      type: 'checkbox',
                      checked: withUserData,
                      onChange: (event) => setWithUserData(event.target.checked),
                    }),
                    h('span', null, translate('mainWithUserData')),
                  ),
                  h('div', { className: 'dshpcl-muted', style: { marginBottom: '8px', fontSize: '12px' } }, translate('mainWithUserDataHint')),

                  // ── 只在「包含用户数据」时才有意义的选项 ──
                  // 用普通 div 而不是 display:contents——后者会让子元素在 flex 弹窗里
                  // 高度计算失效，两个列表被压成一条缝、滚轮也就没得滚。
                  withUserData
                    ? h(
                        'div',
                        { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },

                  // ── 插件声明（默认全选）──
                  h('h3', { style: { fontSize: '13px', marginTop: '4px' } }, translate('mainPackDeps')),
                  h('div', { className: 'dshpcl-muted', style: { marginBottom: '6px', fontSize: '12px' } }, translate('mainPackDepsHint')),
                  h(
                    'div',
                    { style: { display: 'flex', gap: '6px', marginBottom: '8px' } },
                    h(Btn, {
                      small: true,
                      onClick: () => {
                        const next = {}
                        for (const dep of save.declaredPlugins || []) next[dep.id] = true
                        setPickedDeps(next)
                      },
                    }, translate('mainSelectAll')),
                    h(Btn, { small: true, onClick: () => setPickedDeps({}) }, translate('mainSelectNone')),
                  ),
                  h(
                    'div',
                    { style: { maxHeight: '200px', minHeight: '72px', overflowY: 'auto', overflowX: 'hidden', border: '1px solid var(--dp-line)', borderRadius: '8px', padding: '8px 10px', flexShrink: 0 } },
                    (save.declaredPlugins || []).length === 0
                      ? h('div', { className: 'dshpcl-muted' }, translate('mainDataEmpty'))
                      : (save.declaredPlugins || []).map((dep) =>
                          h(
                            'label',
                            { key: dep.id, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 0', fontSize: '13px' } },
                            h('input', {
                              type: 'checkbox',
                              checked: pickedDeps[dep.id] === true,
                              onChange: (event) => {
                                const next = event.target.checked
                                setPickedDeps((prev) => ({ ...prev, [dep.id]: next }))
                              },
                            }),
                            h('span', null, dep.id),
                          ),
                        ),
                  ),

                  // ── 插件数据（默认全不选）──
                  h('h3', { style: { fontSize: '13px', marginTop: '14px' } }, translate('mainDataTitle')),
                  h('div', { className: 'dshpcl-muted', style: { marginBottom: '6px', fontSize: '12px' } }, translate('mainDataHint')),
                  h(
                    'div',
                    { style: { maxHeight: '140px', minHeight: '56px', overflowY: 'auto', overflowX: 'hidden', border: '1px solid var(--dp-line)', borderRadius: '8px', padding: '8px 10px', flexShrink: 0 } },
                    (save.dataPlugins || []).length === 0
                      ? h('div', { className: 'dshpcl-muted' }, translate('mainDataEmpty'))
                      : (save.dataPlugins || []).map((item) =>
                          h(
                            'label',
                            { key: item.name, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 0', fontSize: '13px' } },
                            h('input', {
                              type: 'checkbox',
                              checked: pickedData[item.name] === true,
                              onChange: (event) => {
                                const next = event.target.checked
                                setPickedData((prev) => ({ ...prev, [item.name]: next }))
                              },
                            }),
                            h('span', null, item.name + ' · ' + (item.bytes / 1024 / 1024).toFixed(1) + ' MB'),
                          ),
                        ),
                  ),

                  // ── 凭据 ──
                  h(
                    'label',
                    { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '14px', paddingTop: '10px', borderTop: '1px dashed var(--dp-line)', fontSize: '13px' } },
                    h('input', {
                      type: 'checkbox',
                      checked: includeSecrets,
                      onChange: (event) => setIncludeSecrets(event.target.checked),
                    }),
                    h('span', null, translate('mainIncludeSecrets')),
                  ),
                        )
                      : null,

                  // ── 文件名 + 导出目录 ──
                  h('h3', { style: { fontSize: '13px', marginTop: '14px' } }, translate('mainFileName')),
                  h('div', { className: 'dshpcl-muted', style: { marginBottom: '6px', fontSize: '12px' } }, translate('mainFileNameHint')),
                  h('input', {
                    className: 'dshpcl-input',
                    placeholder: translate('mainFileNamePlaceholder'),
                    value: packFileName,
                    onChange: (event) => setPackFileName(event.target.value),
                  }),

                  h('h3', { style: { fontSize: '13px', marginTop: '14px' } }, translate('mainOutDir')),
                  h('div', { className: 'dshpcl-muted', style: { marginBottom: '6px', fontSize: '12px' } }, translate('mainOutDirHint')),
                  h('input', {
                    className: 'dshpcl-input',
                    placeholder: translate('mainOutDirPlaceholder'),
                    value: outDir,
                    onChange: (event) => setOutDir(event.target.value),
                  }),

                  h(
                    'div',
                    { className: 'dshpcl-dialog-actions' },
                    h(Btn, { onClick: () => setShowPack(false) }, translate('cancel')),
                    h(
                      Btn,
                      {
                        variant: 'primary',
                        onClick: () => {
                          setShowPack(false)
                          packMain(withUserData)
                        },
                      },
                      translate('mainStartPack'),
                    ),
                  ),
                ),
              )
            : null,
          h(
            'div',
            { className: 'dshpcl-status-line' },
            h('span', { className: 'dshpcl-dot' + (runtime && runtime.status === 'running' ? ' on' : save.failed > 0 ? ' warn' : '') }),
            h(
              'span',
              null,
              runtime && runtime.status === 'running'
                ? translate('running') + ' · ' + (runtime.url || '') + (runtime.pid ? ' · PID ' + runtime.pid : '')
                : translate('stopped') + ' · ' + save.isolation.workspace,
            ),
          ),
        ),
        h(
          'div',
          { className: 'dshpcl-tabs', role: 'tablist' },
          tabs.map(([id, text]) =>
            h(
              'button',
              {
                type: 'button',
                role: 'tab',
                key: id,
                className: 'dshpcl-tab',
                'aria-selected': tab === id,
                onClick: () => setTab(id),
              },
              text,
            ),
          ),
        ),
        tab === 'overview' ? h(OverviewPane, { detail }) : null,
        tab === 'plugins' ? h(PluginsPane, { detail, onChanged: onReload, onError }) : null,
        tab === 'market'
          ? h(MarketPane, { detail, saves, onChanged: onReload, onError, onNotify, onOpenMarket })
          : null,
        tab === 'secrets' ? h(SecretsPane, { detail, onError, onNotify }) : null,
        tab === 'pack' ? h(PackPane, { detail, onError, onNotify, onChanged: onReload }) : null,
        tab === 'logs' ? h(LogsPane, { detail, onError }) : null,

        // 进度浮窗：打包/导入时出现在右下角，点「-」收成一条，任务不中断
        progress === null
          ? null
          : h(
              'div',
              { className: 'dshpcl-progress' },
              h(
                'div',
                { className: 'dshpcl-progress-head' },
                h(
                  'span',
                  { className: 'dshpcl-progress-title' },
                  translate(
                    progress.phase === 'error'
                      ? 'progressError'
                      : progress.phase === 'done'
                        ? 'progressDone'
                        : progress.phase === 'importing'
                          ? 'progressImporting'
                          : progress.phase === 'updating'
                            ? 'progressUpdating'
                            : 'progressPacking',
                  ),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshpcl-progress-min',
                    title: translate(progressMin ? 'progressExpand' : 'progressMinimize'),
                    onClick: () => setProgressMin((v) => !v),
                  },
                  progressMin ? '▢' : '−',
                ),
              ),
              progressMin
                ? null
                : h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                    h(
                      'div',
                      { className: 'dshpcl-progress-track' },
                      progress.percent > 0
                        ? h('div', { className: 'dshpcl-progress-fill', style: { width: progress.percent + '%' } })
                        : h('div', { className: 'dshpcl-progress-fill indeterminate' }),
                    ),
                    h(
                      'div',
                      { className: 'dshpcl-progress-meta' },
                      h('span', null, progress.percent + '%'),
                      h(
                        'span',
                        null,
                        progress.expectedBytes > 0
                          ? (progress.writtenBytes / 1024 / 1024).toFixed(0) +
                            ' / ' +
                            (progress.expectedBytes / 1024 / 1024).toFixed(0) +
                            ' MB'
                          : '',
                      ),
                    ),
                    progress.phase === 'error' && progress.error
                      ? h(
                          'div',
                          { style: { fontSize: '12px', lineHeight: '1.4', wordBreak: 'break-word', maxHeight: '60px', overflow: 'hidden' } },
                          String(progress.error),
                        )
                      : null,
                  ),
            ),
      )
    }

    function WorkSurface() {
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [selected, setSelected] = useState('')
      const [dialog, setDialog] = useState(null)
      const onError = useCallback((message) => {
        setError(message)
        setNotice('')
      }, [])
      const onNotify = useCallback((message) => {
        setNotice(message)
        setError('')
      }, [])

      const { saves, dir, loading, reload } = useSaves(onError)
      const { detail, reload: reloadDetail } = useSaveDetail(selected, onError)

      useEffect(() => {
        if (saves.length === 0) {
          if (selected !== '') setSelected('')
          return
        }
        if (selected === '' || !saves.some((row) => row.id === selected)) setSelected(saves[0].id)
      }, [saves, selected])

      const openCreate = () =>
        setDialog({
          kind: 'create',
          title: translate('create'),
          placeholder: translate('newSaveName'),
          value: '存档' + (saves.length + 1),
          confirmText: translate('create'),
        })

      const openInstallRuntime = (save) =>
        setDialog({
          kind: 'install-runtime',
          saveId: save.id,
          title: translate('installRuntime'),
          placeholder: translate('installRuntimeHint'),
          value: 'latest',
          confirmText: translate('installRuntime'),
        })

      const openRename = (save) =>
        setDialog({
          kind: 'rename',
          saveId: save.id,
          title: translate('rename'),
          placeholder: save.name,
          value: save.name,
          confirmText: translate('rename'),
        })

      const openDelete = (save) =>
        setDialog({
          kind: 'delete',
          saveId: save.id,
          title: translate('remove'),
          message: translate('confirmDelete') + '  ' + save.name,
          danger: true,
          confirmText: translate('remove'),
        })

      const submitDialog = async (name) => {
        const current = dialog
        if (current === null) return
        setDialog(null)
        try {
          if (current.kind === 'create') {
            const data = await postJson('/dsh-encapsulation/save/create', { name })
            onNotify('已新建 ' + data.id)
            await reload()
            setSelected(data.id)
            return
          }
          if (current.kind === 'install-runtime') {
            onNotify('正在安装运行时 ' + name + '…')
            const data = await postJson('/dsh-encapsulation/harness/install', { id: current.saveId, version: name })
            onNotify('运行时已装：@deepseek-ai/dsh@' + data.version)
            await reload()
            await reloadDetail()
            return
          }
          if (current.kind === 'rename') {
            await postJson('/dsh-encapsulation/save/rename', { id: current.saveId, name })
            onNotify('已改名')
            await reload()
            await reloadDetail()
            return
          }
          await postJson('/dsh-encapsulation/save/delete', { id: current.saveId })
          onNotify('已删除')
          setSelected('')
          await reload()
        } catch (err) {
          onError(err instanceof Error ? err.message : String(err))
        }
      }

      return h(
        'section',
        { className: 'dshpcl-root', 'data-dshpcl': 'workbench' },
        h('style', null, STYLES),
        h(
          'header',
          { className: 'dshpcl-head' },
          h(
            'div',
            null,
            h('h1', { className: 'dshpcl-title' }, translate('title')),
            h('p', { className: 'dshpcl-sub' }, translate('subtitle')),
          ),
          h(
            'div',
            { className: 'dshpcl-actions' },
            h(Btn, { icon: 'plus', onClick: openCreate }, translate('create')),
            h(Btn, { icon: 'refresh', onClick: () => { reload(); reloadDetail() } }, translate('refresh')),
          ),
        ),
        error !== '' ? h('div', { className: 'dshpcl-alert' }, h(Icon, { name: 'x' }), h('span', null, error)) : null,
        notice !== '' ? h('div', { className: 'dshpcl-alert ok' }, h(Icon, { name: 'check' }), h('span', null, notice)) : null,
        dialog !== null
          ? h(Dialog, {
              key: dialog.kind + ':' + (dialog.saveId || ''),
              state: dialog,
              onCancel: () => setDialog(null),
              onConfirm: submitDialog,
            })
          : null,
        h(
          'div',
          { className: 'dshpcl-layout' },
          h(
            'aside',
            { className: 'dshpcl-list' },
            h(
              'div',
              { className: 'dshpcl-list-head' },
              h('span', null, translate('saves') + ' · ' + saves.length),
              h('span', { title: dir }, dir ? dir.slice(-28) : ''),
            ),
            h(
              'div',
              { className: 'dshpcl-list-body' },
              loading && saves.length === 0
                ? h('div', { className: 'dshpcl-empty' }, h('strong', null, translate('loading')))
                : saves.length === 0
                  ? h(
                      'div',
                      { className: 'dshpcl-empty' },
                      h('strong', null, translate('empty')),
                      h('div', { className: 'dshpcl-muted' }, translate('emptyHint')),
                      h(Btn, { icon: 'plus', onClick: openCreate }, translate('create')),
                    )
                  : saves.map((row) => {
                      const label = runtimeLabel(row.runtime)
                      return h(
                        'button',
                        {
                          type: 'button',
                          key: row.id,
                          className: 'dshpcl-row' + (row.id === selected ? ' active' : ''),
                          onClick: () => setSelected(row.id),
                        },
                        h(
                          'div',
                          { className: 'dshpcl-row-top' },
                          h('span', { className: 'dshpcl-dot' + (row.runtime && row.runtime.status === 'running' ? ' on' : row.failed > 0 ? ' warn' : '') }),
                          h('span', { className: 'dshpcl-row-name' }, row.name),
                          h(Badge, { tone: row.isolated ? 'ok' : 'bad' }, row.isolated ? '✓' : '!' + row.failed),
                        ),
                        h('div', { className: 'dshpcl-row-meta' }, row.harness || 'no runtime'),
                        h(
                          'div',
                          { className: 'dshpcl-badges' },
                          h(Badge, null, translate('pluginCount') + ' ' + (row.pluginsSummary ? row.pluginsSummary.total : 0)),
                          row.runtime && row.runtime.status !== 'stopped' ? h(Badge, { tone: label.tone }, label.text) : null,
                        ),
                      )
                    }),
            ),
          ),
          detail
            ? h(SaveDetail, { detail, saves, onReload: reloadDetail, onError, onNotify, onAskRename: openRename, onAskDelete: openDelete, onOpenMarket: () => openMarket(), onAskInstallRuntime: openInstallRuntime })
            : h(
                'div',
                { className: 'dshpcl-detail' },
                h(
                  'div',
                  { className: 'dshpcl-empty' },
                  h('strong', null, translate('empty')),
                  h('div', null, translate('emptyHint')),
                  h(Btn, { icon: 'plus', onClick: openCreate }, translate('create')),
                ),
              ),
        ),
      )
    }

    class Boundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        if (typeof console !== 'undefined' && console.error) console.error('[dsh-encapsulation]', error)
      }

      render() {
        if (this.state.error !== null) {
          const message = this.state.error && this.state.error.message ? this.state.error.message : String(this.state.error)
          return h(
            'div',
            { className: 'dshpcl-root', style: { padding: '24px' } },
            h('style', null, STYLES),
            h('div', { className: 'dshpcl-alert' }, h('span', null, '存档管理渲染出错：' + message)),
          )
        }
        return this.props.children
      }
    }

    function Workbench() {
      return h(Boundary, null, h(WorkSurface))
    }

    // ------------------------------------------------------------------ 侧栏图标
    function SaveIcon({ size }) {
      const edge = typeof size === 'number' ? size : 20
      return h(
        'svg',
        {
          width: edge,
          height: edge,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          focusable: false,
        },
        h('path', { d: 'M4 7.5 12 3.5l8 4v9L12 20.5l-8-4z' }),
        h('path', { d: 'M4 7.5 12 11.5l8-4M12 11.5v9' }),
      )
    }

    // ------------------------------------------------------------------ 注册
    return {
      name: NS,
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        if (ctx.locale) {
          try {
            ctx.locale.register(NS, 'zh', DICT.zh)
            ctx.locale.register(NS, 'en', DICT.en)
            const bound = ctx.locale.bind(NS)
            translate = (key) => {
              try {
                const value = bound(key)
                return typeof value === 'string' && value !== '' ? value : DICT.zh[key] || key
              } catch {
                return DICT.zh[key] || key
              }
            }
          } catch {
            /* locale 不可用时用内置中文 */
          }
        }

        if (ctx.layout && typeof ctx.layout.selectPanel === 'function') {
          openMarket = (panelId) => {
            try {
              ctx.layout.selectPanel(panelId || 'dsh-market')
            } catch {
              /* 宿主没有这个面板时保持当前页 */
            }
          }
        }

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: 'dsh-encapsulation', order: 45, label: () => translate('title') }, SaveIcon),
        )
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsh-encapsulation' }, Workbench))
      },
    }
  },
})

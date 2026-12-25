# Changelog

本文件记录 dsh-encapsulation 的所有值得注意的变更。
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.17.0] - 2026-12-25 —— 版本更新改成后台任务（修「Failed to fetch + 失败 0%」）

用户反馈（0.2.2-rc.5，官方安装版）：点「下载并更新」后顶部出现红色 `Failed to fetch`，
右下角进度浮窗停在「失败 0%」。

- **根因**：0.16.0 的 `POST /dsh-encapsulation/main-harness/update` 是**同步长请求**——要等 300 MB
  下载完、校验、关插件、启动安装器之后才写响应。下载慢 / 网络抖动 / 中间层超时会让前端 fetch
  断成 `Failed to fetch`，而后端还在跑；用户既没进度也看不到真实错误。且后端所有 error 分支都把
  `percent` 归零，界面就成了「失败 0%」。
- **修法**：
  - `POST /main-harness/update` **立即返回** `200 { ok:true, started:true, taskId }`；检查更新 →
    下载/校验 → 关第三方插件 → 启动安装器都在后台任务里跑。结果字段与旧同步接口一致，放在
    `GET /dsh-encapsulation/progress` 的 `progress.result`（`progress.kind === 'update'`）。
  - 前端轮询 `/progress`：`updating` 显示下载进度；`done` 弹通知（含关闭了多少第三方插件）并刷新
    界面；`error` 时顶部红条显示后台给出的真实原因，进度窗也显示错误文本；**`error` 保留失败时的
    百分比**（不再归零）。通知用 `startedAt:phase` 去重，不会重复弹。
  - 更新任务进行中（`progress.kind === 'update' && progress.phase === 'updating'`）「版本更新」按钮
    禁用；重复 POST 仍由 `updateRunning` 返回 409。
- 顺带修复备份包里的 `restore-links.ps1`：PS 5.1 下 `$pkg.dependencies.($p.id) = ...` 对
  `@local/comfyui-image` 这类带 `/` 的依赖名会抛「找不到属性」并中止，第三方插件恢复不起来。
  改成 `$pkg.dependencies.PSObject.Properties[$p.id]` 命中则赋 `Value`，否则 `Add-Member -Force`。
- **同样的根因也命中了「封包 + 数据」**：`POST /dsh-encapsulation/main-harness/export` 原本是
  同步打包 1 GB 的长请求（30~60 秒）。同样改为后台任务：`POST` 立即返回
  `200 { ok:true, started:true, taskId }`，进度/结果写进 `progress.kind === 'main-pack'`；
  前端轮询拿到 `done` 后弹「已导出 / 有 N 个文件没打进去 / 含明文凭据」提示（与旧同步返回一样），
  `error` 在顶部红条与进度窗显示真实原因并**保留失败时的百分比**；打包中「封包+数据」按钮禁用，
  重复打包返回 409，与「版本更新」任务互斥（进行中一方会 409 挡住另一方）。
  `createRoutes` 新增可注入 `packMainHarness`（测试用 stub，不写 1 GB）。
- **测试**：`test/updateRoutes.test.mjs` 全部改为轮询驱动，并新增「POST 立即返回、不等下载」
  与「下载后校验失败保留进度百分比」两条用例；新增 `test/mainPackRoutes.test.mjs` 5 条
  （POST 立即返回、打包中 409、失败保留百分比、实现抛错、非法目录 400）；
  `node --test test/*.test.mjs` → **115 / 115 通过**。
- **VM 实测**（dsh-test-win，Windows 10）：把 0.17.0 部署到 VM 的
  `~/.dsh/linked-plugins/dsh-encapsulation` 后，用用户同版本 `C:\dsh-home` 的 0.2.2-rc.5 对真实 feed
  （0.3.0-rc.5，安装包 298 MB，首次下载）走了一遍完整更新：
  - 点「版本更新」→ 确认「下载并更新」→ POST 立即返回，右下角进度浮窗立刻显示「正在下载更新 xx%」；
  - 进度走到 100%（298/298 MB）→ 校验 → 关闭 27 个第三方插件（bundle + patch 条目）→ 官方安装器窗口弹出
    （「选择安装位置 / 立即安装」）；
  - 界面顶部出现绿色完成通知「…已关闭 27 个第三方插件（原配置已备份），新版本启动时不会加载旧插件…」；
  - 全程没有 `Failed to fetch`，进度百分比正常，失败态也保留百分比（单测覆盖）。
  - 同一份部署里实测了 0.17.0 的「封包 + 数据」（勾选用户数据、插件全选、不带插件数据、不含凭据）：
    点「封包 + 数据」→ 开始打包 → 确认约 730 MB → 按钮立刻变「读取中…」，右下角进度浮窗
    「正在打包 14% → 26% → 57% → 69% → 100%（858 MB）」→ 完成通知
    「已导出：C:\USERS\91466\EXPS\用户harness-0.2.2-rc.5-20261223-232044-data.zip」+ 进度窗「完成 100%」，
    全程没有 `Failed to fetch`。（VM 里默认导出目录 `D:\创造dshPCL\saves\exports` 因为没有 D: 盘报 EPERM，
    这是 VM 环境问题；在弹窗里把「导出到」改成 `C:/USERS/91466/EXPS` 后正常。该 EPERM 也是通过顶部
    红条如实显示的，不是 `Failed to fetch`。）

## [0.16.0] - 2026-12-16 —— 更新前自动关闭所有第三方插件（防崩）

- **开始更新主 Harness 时，先自动关闭当前 profile 的所有第三方插件，新版本首次启动只加载官方内核。**

  背景：DSH 版本更新后旧第三方插件经常加载失败，甚至把整个界面拖崩。现在点「下载并更新」后，
  在下载、校验通过、启动安装程序**之前**执行「关闭所有第三方插件」：

  - `~/.dsh/profiles/<当前profile>/package.json` → `dsh.profile.bundles`：移除所有非 `@deepseek-ai/*` 的 bundle；
    `@deepseek-ai/*`（`dsh-base` / `dsh-web-app` 等官方内核）保留，否则 DSH 起不来；`dependencies` 保留（只是关闭，不是卸载）。
  - `cordis.patch.yml`：给文件中所有第三方条目（顶层 override 与 `insert` 子项，判定标准是 `name` 不以 `@deepseek-ai/` 开头）
    在文件末尾追加 `- id / name / disabled: true` 覆盖；原内容、注释、官方条目一律不改。
  - 备份：改动前把 `package.json` 与 `cordis.patch.yml` 原文写进
    `~/.dsh/data/dsh-encapsulation/update-plugin-guard.json`（含禁用清单）。
  - 失败保护：关闭插件失败 → 接口 500、不启动安装程序；安装程序启动失败 → 自动用备份回滚插件状态并在报错里说明。
  - 幂等：已经关闭的不会重复追加，第二次调用 `changed:false`（不会覆盖首次备份）。
  - **dsh-encapsulation 自己也是第三方插件，同样会被关闭**；新版本启动后请在 DSH 原生「插件」管理里按需重新启用，
    或直接用备份文件恢复原配置（`pluginGuard.restorePlugins(backupFile)`）。
  - 接口 `POST /dsh-encapsulation/main-harness/update` 的响应新增 `pluginsGuard`：
    `{ changed, profile, bundles[], entries[], backupFile }`；确认弹窗文案和操作提示写明「更新会先关闭所有第三方插件」。
  - 新增 `lib/pluginGuard.js`：`disableAllPlugins` / `restorePlugins` / `scanPatchText` / `partitionBundles` 等纯逻辑，
    `createRoutes` 支持注入 `disablePlugins` / `restorePlugins`（测试用 spy，绝不碰真实 profile）。

- **测试**：`node --test test/*.test.mjs` → 108 / 108 通过（新增 `test/pluginGuard.test.mjs` 10 条 +
  `test/updateRoutes.test.mjs` 3 条 + tar.gz 上传导入回归 1 条）。另外用本机真实 desktop profile 的**临时副本**验证：
  22 个第三方 bundle 被关闭、2 个官方 bundle 保留、patch 追加 5 个第三方条目的 disabled 覆盖
  （dsh-context / dsh-purge / dsh-encapsulation / vm-control / comfyui-experience）、二次调用 changed:false、
  恢复后两份文件与原文逐字节一致。

### VM 实测（dsh-test-win，Windows 10 22H2，只在虚拟机里做）

1. 0.16.0 部署到 VM 的 `linked-plugins\dsh-encapsulation`，VM 内 node v24.21.0 跑 pluginGuard / updater /
   updateRoutes 三个测试文件 → 22 pass / 0 fail。
2. 为在界面上触发「有新版本」，用 `DSH_ENCAPSULATION_UPDATE_FEED` 指向宿主机假 feed
   （latest 0.4.0-rc.1；下载地址、大小、sha512 仍指向真实的 0.3.0-rc.2 安装包）。
   0.3.0-rc.2 的存档管理显示「发现新版本 v0.4.0-rc.1（当前 v0.3.0-rc.2）」；确认弹窗带新文案：
   「开始更新时会先把所有第三方插件设为关闭（原配置会备份）…」。
3. 点「下载并更新」：复用已缓存并通过 sha512 校验的安装包（`cached:true`）→ **立刻把 profile 改成全关**：
   - `dsh.profile.bundles` 25 → 3（`@deepseek-ai/dsh-base`、`dsh-web-app`、`dsh-desktop-host`）；
   - `cordis.patch.yml` 末尾追加 5 条 disabled 覆盖
     （dsh-context / dsh-purge / dsh-encapsulation / vm-control / comfyui-experience）；
   - 备份 `update-plugin-guard.json`（createdAt 03:19:59Z；bundlesDisabled 22 条、entriesDisabled 5 条）。
   DSH 的 HMR 随即热卸载插件——左侧「存档管理」等入口立即消失。
4. 同目录覆盖安装时，官方安装器弹出「DeepSeek Harness 正在运行，请先在系统托盘中退出应用后重试」。
   退出全部 DSH 进程后重新运行 `updates/` 里的安装包 → 立即安装 → 完成 → 0.3.0-rc.2 启动：
   **左侧只剩「插件 / 自动化任务 / 更多」，没有任何第三方插件入口**（存档管理、上下文洞察、演示文稿都不在），
   插件页也不再列出第三方插件 —— 新版本首次启动只加载了官方内核，没有旧插件参与启动。
5. 收尾：用 guard 备份把 profile 恢复回更新前（25 个 bundle），重启 DSH，VM 恢复为测试前状态。

实测后补充的文案：确认弹窗与接口 `note` 都写明「若安装向导提示 DeepSeek Harness 正在运行，请先从系统托盘退出
DSH，再重新运行已下载的安装程序（`~/.dsh/data/dsh-encapsulation/updates/`）」。

> 测试期发现：在 VM 里跑 **旧版** `test/updateRoutes.test.mjs`（未带 disablePlugins 注入）时，默认实现会直接改真实的
> `~/.dsh/profiles/desktop`（这正是生产行为）。0.16.0 的测试 fixture 已显式注入 spy；跨机验证时务必先同步新版测试文件，
> 或在临时 profile 上跑。

### Linux 双机验证与跨平台修复（2026-12-21，两台 VMware Ubuntu 24.04）

第二台 Linux VM：`dsh-test-linux-b`（完整克隆自 `dsh-test-linux` 的关机状态；新 UUID / 新 MAC，静态 IP
`192.168.109.130`；原机 `dsh-test-linux` 仍是 DHCP `192.168.109.129`）。两机均为 Ubuntu 24.04.5 / Node v22.23.5，
互相能访问 22 端口。

首次用 `tools/vm-test/run.mjs` 在两台机上跑全套 `test/*.test.mjs`：两台都 **99 pass / 8 fail**，暴露出三处
Windows-only 假设；修复后两台都是 **108 / 108 通过**，`node scripts/selfcheck.mjs` 各 7/7 全过。

1. **verifyPack 依赖外部 `tar -tf` 列 zip 条目，Linux 上必失败。**
   Windows 的 bsdtar 能列 zip，GNU tar 不支持 → Linux 上校验主 Harness 备份一律返回「tar -tf 失败，包可能损坏」。
   修法：`lib/zip.js` 新增 `listZipEntries()` 直接读 zip 中央目录（只读尾部 64 KB + 中央目录，不读条目内容），
   `verifyPack` 改为 async 并改用它；顺带修了 `resources/app.asar` 会被 `app.asar.unpacked/` 的前缀误匹配成「存在」的判断
   （文件条目改为精确匹配，目录仍按前缀匹配）。
2. **resolveExportDir 只拦 Windows 系统目录，Linux 上的 /etc、/usr 等不受保护；exportDir 测试写死了 Windows 路径。**
   实现按 `process.platform` 分平台：Windows 仍拦 `C:\Windows / Program Files / ProgramData`；Linux 拦
   `/bin /sbin /etc /usr /boot /dev /proc /sys /lib /lib64 /run /var /root`；绝对路径报错示例也按平台给。
   `test/exportDir.test.mjs` 的根目录 / 普通路径 / 系统目录断言改成平台分支（Linux 用 `/`、`/tmp/data/packs`、`/etc` 等）。
3. **`pack/import` 的 dataBase64 上传分支强制给文件名拼 `.zip`，Linux 导出的 `.dsavepack.tar.gz` 被当 zip 解压。**
   实测：A 机导出 1115 字节 `.dsavepack.tar.gz` → 传到 B 机 → B 机上传导入报
   「不是有效的 zip：找不到中央目录结尾（EOCD）」。修法：按内容魔数判容器（`1f 8b` → tar.gz，`50 4b` → zip，
   兜底再按文件名），落盘时保留或补正确的扩展名（tar.gz / zip）。新增回归测试：把 zip 重打成 tar.gz，
   用不带扩展名的 fileName 走 dataBase64 上传，必须导入成功。

**跨机封包实测**（`tools/vm-test/cross-pack.mjs`，全程走插件 HTTP 路由 + 各自机器的临时 savesDir，不碰真实存档）：

| 方向 | 导出 | 导入 | 校验 |
|---|---|---|---|
| A → B | `.dsavepack.tar.gz` 1115 字节 | 成功（新 id `cross-linux`） | 12/12 全过 |
| B → A | `.dsavepack.tar.gz` 1114 字节 | 成功（新 id `cross-linux`） | 12/12 全过 |

12 项校验：id 一致、isolation 重写为新 id、session 内容、`.credentials.yaml` 密钥、attachments、node_modules 依赖、
profile package.json、plugins.json 两条（含 enabled:false）、saves 列表、save 详情接口可读、同一封包二次导入 id 避让
（`cross-linux-2`）、两次导入后存档数为 2。（workspace 目录按现有设计不随封包迁移。）

## [0.15.0] - 2026-12-16 —— 主 Harness 版本更新

- **存档管理 → 主 Harness 新增「版本更新」按钮；当前已是最新版本时按钮置灰且不可点击。**

  | 状态 | 按钮 |
  |---|---|
  | 检测到新版本（当前 < feed 最新） | 可点击 → 弹出确认框 → 下载并启动官方安装向导 |
  | 当前 == 最新，或当前 > 最新 | `disabled`（半透明灰 + `cursor:not-allowed`），旁边显示「已是最新版本 · vX」 |
  | 检查失败（断网 / feed 不可解析） | 可点击重试，标题显示原因 |
  | 正在检查 / 正在下载 | `disabled`，按钮显示「检查更新…」/「正在更新…」 |

- **版本检测：不写死版本号，读官方更新源。**

  1. 当前版本来自 `detectMainHarness()`（读 `resources/app.asar` 里的 `package.json`）：本机实测 `@deepseek-ai/dsh-desktop@0.2.2-rc.5`；
  2. 最新版本来自安装目录里的 `resources/app-update.yml`：`provider: generic` + `url` + `channel: nightly`
     → `https://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml`（读不到时退回这个内置地址）；
  3. 解析 feed 的 `version / files[].url / size / sha512 / releaseDate`，按 semver 比较（正确处理 `0.2.2-rc.5 < 0.3.0-rc.2`、`rc.5 < rc.10`、`rc < 正式版`）；
  4. 版本检查结果内存缓存 10 分钟（同一安装版本 + 同一 feed 不重复联网）；点「刷新」或 `?refresh=1` 强制重查。
  5. 可用 `DSH_ENCAPSULATION_UPDATE_FEED` 环境变量覆盖 feed 地址（离线测试 / 内网镜像）。

  2026-12-16 真实 feed 实测：

  ```
  当前 0.2.2-rc.5 → 最新 0.3.0-rc.2（updateAvailable=true）
  安装包 https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.2-win-x64.exe
  大小   312,603,688 字节
  sha512 NZ65rWC/sdicOeSLc57jshUH9ELEtakAJBkWCgR9IoEXKX/8ovks6DuJlNZ7UOp+ASKtGMRp5a4mC5FLKUQISw==
  ```

- **更新流程：下载 → 大小与 sha512 双校验 → 启动官方安装向导（不会静默覆盖程序）。**

  - `POST /dsh-encapsulation/main-harness/update` 必须带 `{ confirm: true }`（防误触）；
  - 安装包下载到 `~/.dsh/data/dsh-encapsulation/updates/<文件名>`（可用 `DSH_ENCAPSULATION_UPDATE_DIR` 改），先写 `.part`，
    大小不符或 sha512 不匹配时删除 `.part` 并报错，绝不留半成品；
  - 同一版本已下载且校验通过时直接复用，不重复下载 300+ MB；
  - 校验通过后用 `cmd /c start "" "<installer>"` 启动官方安装向导（与双击同一路径）；
    安装程序覆盖的是程序文件，用户数据在 `~/.dsh`，不受影响；安装时当前 DSH 会退出，装完重新打开即可；
  - `{ silent: true }` 透传 NSIS `/S`（仅自动化测试用）；
  - 下载进度复用 `/dsh-encapsulation/progress`（`phase: 'updating'`），界面右下角浮窗显示百分比与 MB。

- **新增接口**：`GET /dsh-encapsulation/main-harness/update-info`、`POST /dsh-encapsulation/main-harness/update`。
  主 Harness 行的 `capabilities` 从 `['refresh','pack']` 变为 `['refresh','pack','update']`。

- **测试**：`node --test test/*.test.mjs` → 93 / 93 通过（新增 `test/updater.test.mjs` 15 条 +
  `test/updateRoutes.test.mjs` 8 条 + client 源码断言 1 条）。覆盖真实 feed 形态解析、semver 比较、缓存与强制刷新、
  sha512 校验失败清理、已最新时不下载、确认参数、静默参数、已下载复用、安装器启动参数。

### VM 实测（dsh-test-win，Windows 10 22H2，全程只在虚拟机里做）

1. 部署 0.15.0 到 VM 的 linked-plugins\dsh-encapsulation（备份旧版到 `.bak-0.14.0`），重启 DSH（0.2.2-rc.5）；
   VM 内用自带 node v24.21.0 跑 updater / updateRoutes / client / mainHarness 四个测试文件 → 36 pass / 0 fail；
   真实 feed 检查：`0.2.2-rc.5 → 0.3.0-rc.2`，`updateAvailable=true`。
2. 存档管理 → 主 Harness 显示「发现新版本 v0.3.0-rc.2（当前 v0.2.2-rc.5）」，「版本更新」按钮可点。
3. 点击「版本更新」→ 确认弹窗（当前 v0.2.2-rc.5 → 最新 v0.3.0-rc.2，安装包 298 MB）→「下载并更新」：
   约 8 秒下载 312,603,688 字节，浮窗 100% / 298 MB，sha512 校验通过，官方安装向导弹出。
4. 向导「立即安装」解压完成 →「完成」→ 新版 0.3.0-rc.2 启动（装在
   `%LOCALAPPDATA%\Programs\DeepSeek Harness`，见下面第 5 条）。
5. **重要行为**：VM 里的旧主 Harness（`C:\dsh-home`）是从迁移包解压的，不是官方安装器装的，
   官方安装器不认这个目录（手动强制 `/D=C:\dsh-home` 会报「请选择空文件夹，或 DeepSeek Harness 原来的安装目录」）。
   所以插件里**故意不传 `/D=`**，让安装器自己判断：迁移包版会装到默认目录，官方安装版会用它记住的原目录。
   确认弹窗与接口 note 都写明了这一点。
6. 新版 DSH 0.3.0-rc.2 的存档管理里：主 Harness `@deepseek-ai/dsh-desktop@0.3.0-rc.2`，
   提示「已是最新版本 · v0.3.0-rc.2」，「版本更新」按钮**置灰且不可点击**；27 个插件在 0.3.0-rc.2 下正常加载。

## [0.14.1] - 2026-12-16 —— 封包完整性修复（Windows VM 实测）

- **修复：封包报「失败」却在桌面留下一个缺文件的半成品 zip（tar 遇到不可读文件后中止遍历）。**

  2026-12-15 实测：Windows 的 bsdtar 遇到第一个打不开的条目（被 Defender 拦住的
  `redteam/setup.sh`、`dsh-purge/scripts/redteam-setup.sh`）会**中止后续所有目录的遍历**，
  而只报一条错。结果 zip 只有 483 MB（正常 1.1~1.2 GB）、少了一整批目录：
  `attachments`（552 MB）、`profiles/<profile>/node_modules`（插件本体）、`data`、`palate`、
  `plugins` 等全都不在包里；但 zip 仍带 EOCD、看起来"已经好了"。

  修复：
  1. 打包前预扫「可执行脚本类」文件是否可读 + 所有断链，提前加 `--exclude`；
  2. 解析 tar 报告的打不开路径，动态追加 `--exclude` 重试（最多 12 次）；
  3. tar 非零退出或 `verifyPack` 门检不通过时，**删除半成品 zip**，不再留一个包骗人；
  4. 成功时回报 `skippedUnreadable`，界面提示「已跳过 N 个无法读取的文件（通常被杀毒软件拦截）」；
  5. 失败提示从固定文案改成带上 tar 的真实错误行；进度浮窗的失败态不再显示「正在打包」。

  复现验证：修复后同一环境打出的包为 26283 条目 / 1169.5 MB，附件、插件 node_modules、
  启动器、restore-links.ps1、linked-plugins 全部齐全，门检通过。

- **修复：迁移包解压时 `Can't create ...\node_modules\dsh-comfyui-plus` 一堆报错（符号链接不该进包）。**

  2026-12-16 在 Windows 10 VM 实测：解压新包时 bsdtar 对
  `.dsh/profiles/desktop/node_modules/*` 下 13 个 `link:` 插件的符号链接逐个报
  `Can't create ...`（普通用户没有 SeCreateSymbolicLinkPrivilege，且链接指向原机的
  `D:\dsh-top-work\...`，就算建出来也是坏链），解压退出码为 1。
  这些插件本来就由 `linked-plugins/` 源码 + `restore-links.ps1` 重新安装，
  打包时应当全部剔除：
  - 新增 `collectSymlinks()` 递归列出 node_modules 里的所有符号链接（不只是断链）
  - 动态 `--exclude` 掉这些路径

  同一轮 VM 验证的结论：修复后的包下载 1169.6 MB → 解压 → `Start-DSH.cmd`
  → restore-links 用包内 Electron 运行时跑 `pnpm install` 成功
  （node_modules 顶层 58 项）→ DSH 启动 → 存档管理页显示 27 个插件、隔离自检全绿。

## [0.14.0] - 2026-12-11 —— 主 Harness 迁移包端到端可用

**这一版的主题是「真的能在别人的电脑上跑起来」。**
在全新 Windows 10 VM 上完整验证了整条链路，挖出并修掉 8 个宿主机测不出来的 bug。
最终状态：解压 → 双击启动器 → 自动装依赖 → DSH 启动 → 27 个插件全部加载。

- **封包与导入增加进度浮窗，可点「−」收起。**

  以前点「开始打包」后只能干等 30 秒以上，界面上只有按钮里那个"读取中…"。

  现在右下角出现浮窗：精确百分比、已写入 / 预计大小、可最小化成一条（任务照常跑，不中断）。

  **实现上绕过了一个坑**：最初想用 `tar -v` 的输出行数算进度，实测它的 stderr 是**块缓冲**的——
  前 8 秒只吐 13 行、最后 1 秒突然吐出 8775 行，进度条会一直停在 0% 然后瞬间跳 99%，
  比没有还糟。

  改成**监控输出文件的大小增长**：实测每秒稳定写 10-20 MB，百分比连续可靠
  （39 MB → 66 → 104 → 157 → 214 → 293 → 349 → 382 MB，一路平滑）。
  百分比按「已写入 / 源字节数 × 0.35」估算，实测准确度很高。

  导入同理：按解压目标目录的落盘字节估算。进度浮窗用常驻轮询而非 busy 触发——
  存档的「导入封包」在 PackPane 里，SaveDetail 感知不到它的 busy。

- **启动器改为「弹窗询问 + 覆盖或退出」，并在成功后自删。**

  以前 `启动 DSH.cmd` 在检测到本机已有 `.dsh` 时，用控制台 `choice` 问
  "替换 / 用现有的"，选"用现有的"会直接启动——等于拿旧配置跑新包。

  现在改成：

  | 本机状态 | 行为 |
  |---|---|
  | 没有 `.dsh` | 直接部署 → 启动 → **自删启动器** |
  | 已有 `.dsh` → 弹窗选「是」 | 改名备份旧配置（`.dsh.bak-时间戳`）→ 部署 → 启动 → 自删 |
  | 已有 `.dsh` → 弹窗选「否」 | 弹窗提示"当前电脑已有用户 harness" → **退出，不启动** |

  **中文弹窗的坑**：先试 VBScript `Popup`，但 UTF-8 写的 `.vbs` 被 cscript 按 GBK 解析，
  中文直接导致语法错误（`缺少 ')'`）。改用 PowerShell `-EncodedCommand` ——
  参数是 UTF-16LE 的 Base64（纯 ASCII），彻底绕开代码页问题，实测中文正常。

  自删放在 `start` 启动之后（延迟 3 秒），否则脚本被删会让后续命令失效。

- **主 Harness 备份包加三处声明，防止被误当作用户配置。**

  一个备份包里既有整个程序、又有一份 `.dsh`，解压后很容易被当成"我的配置目录"去改。
  现在每个包都带：

  | 声明 | 位置 | 作用 |
  |---|---|---|
  | `README-BACKUP.txt` | 包根目录 | 醒目说明"这是备份包，不是安装程序也不是配置目录" |
  | `.dsh/.backup-origin.json` | `.dsh` 内部 | **部署后会跟着复制到用户目录**，记录这份数据来自备份 |
  | `backup.json` | 包根目录 | 机器可读的清单（哪些插件、有没有凭据） |

  中间那份是关键：它随 `.dsh` 一起落到 `%USERPROFILE%\\.dsh`，下次另一个包的启动器
  就能看出"现有配置是从某个备份来的"，而不是用户手工建的。

  **踩了两个坑**：

  1. `packMainHarness` 的参数里没有 `info`，我在声明里写了 `info.product` / `info.version`，
     直接 `ReferenceError`——而外面套着 `catch {}`，错误被静默吞掉，连原本正常的
     `backup.json` 一起没写进去。教训：静默 catch 会把"写失败"伪装成"没写"。
  2. **Windows 的 bsdtar 用本地代码页写文件名、不置 UTF-8 标志**，中文名在 zip 里变成
     `???? DSH.cmd`。包内文件名全部改成 ASCII（`Start-DSH.cmd`、`README-BACKUP.txt`），
     文件内容仍是中文。

- **把 `link:` / `file:` 插件的源码一起打进包。**

  这是实测踩到的最大坑：10 个自研插件（`dsh-tool-pavo`、`dsh-tool-qwen-orchestrator`、
  `dsh-encapsulation` 自己等）都是 `link:` 指向 `D:\dsh-top-work\plugins\xxx` 的本地源码。
  **这些源码不在 `~/.dsh` 里**，只在 node_modules 下留个符号链接——而符号链接打包时会被跳过
  （断链还会让 bsdtar 整体失败）。结果新机解压后这批插件全都没有，只能从 npm 重装 registry 插件。

  现在打包会：

  1. 读 profile 的 `dependencies`，找出所有 `link:` / `file:` 条目并解析出真实路径
  2. 把源码复制到包内 `.dsh/linked-plugins/<插件名>/`（排除 `node_modules` 与 `.git`）
  3. 写一份 `manifest.json` 记录每个插件的原始路径与类型
  4. 包根目录生成 `restore-links.ps1`

  实测本机 13 个本地插件共约 13 MB，包从 951 MB → 964 MB。

  **`restore-links.ps1` 的策略**：优先把源码复制回**原绝对路径**——`pnpm-lock.yaml` 里记的就是
  绝对路径，能复原就完全不用改动 lock。只有原路径确实建不出来（比如新机没有 D 盘）时，
  才把 `package.json` 的 spec 改指向 `.dsh/linked-plugins/`，那种情况需要重新 `pnpm install`。

  启动器在部署完成后会自动调用它（`start /wait`），恢复完才启动程序。

- **修复启动器的弹窗其实是坏的。**

  上一版把 PowerShell 命令直接拼在 `-EncodedCommand` 后面——而 `-EncodedCommand` 的参数
  必须是 **UTF-16LE 的 Base64**，传明文只会解码失败，弹窗根本不出现（看起来像"点了没反应"）。
  现在改成正确的 Base64，实测解码链路 `GOT=Base64链路验证OK`。

- **真机整轮测试：全新 Windows VM 里跑通，同时挖出 5 个宿主机测不出来的 bug。**

  测试环境：Windows 10 22H2 新装 VM（4 vCPU / 4 GB），解压 1055 MB 的包，跑 `Start-DSH.cmd`。

  1. **`xcopy` 复制 15000+ 文件会整体失败**
     ```
     xcopy "C:\.dsh" "C:\Users\91466\.dsh\" /E /I /H /Y /Q
     → file creation error - The system cannot find the path specified
     ```
     同一份目录换 `robocopy` 一次过：`Dirs 4854 / Files 15178 / FAILED 0`（25 秒）。
     启动器改用 `robocopy /E /R:1 /W:1`，判据改为 `errorlevel 8`（robocopy 的 0-7 都算成功）。

  2. **`package.json` 被写成带 BOM，DSH 直接崩在启动阶段**
     ```
     DeepSeek Harness 无法使用
     Unexpected token "?", "{"... is not valid JSON
     Error invoking remote method 'dsh-desktop:boot'
     ```
     根因是 `ConvertTo-Json | Set-Content -Encoding UTF8`——**PowerShell 5.1 的 `-Encoding UTF8`
     强制写 EF BB BF**，DSH 按纯 UTF-8 解析就炸。改用 `[System.IO.File]::WriteAllText` +
     `UTF8Encoding($false)` 写无 BOM。

  3. **`pnpm` 不在新机 PATH**
     脚本原来直接调 `pnpm install`，新机上没有这个命令。

  4. **包里的 node 是 Linux 壳脚本**
     `runtime/bin/node` 内容是 `#!/bin/sh`，`node.cmd` 也只是个包装器，
     它 exec 的是 `%DSH_DESKTOP_NODE_EXECUTABLE%`——也就是 Electron 主程序。
     直接用 `& $nodeExe ...` 在 Windows 上是**空操作**，pnpm 压根没启动（表现为"静默跳过"）。

  5. **`$PSScriptRoot` 没定义**
     脚本里引用了 `$root` 但从未赋值，包内 runtime 路径算不出来。

  **修复后的效果**：DSH 在全新 Windows 里**成功启动到主界面**（`dsh web: http://127.0.0.1:51439`），
  13 个本地插件全部正确降级为 `.dsh/linked-plugins/` 指向。

- **`restore-links.ps1` 改成三级降级**：包内 Electron 运行时 → 系统 pnpm → 明确报错并给手动命令。

- **深挖到 `pnpm install` 真正跑不起来的三层原因（真机实测第 6、7 个 bug）。**

  修完前 5 个后 `pnpm install` 终于被调起来了，但连续撞三层：

  1. **`ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`**
     包里带的 `node_modules` 是"半残"状态（`.pnpm` 为空、符号链接指向原机的
     `D:\dsh-top-work`）。pnpm 一比对就发现要整目录重建，而**重建需要 TTY 确认**，
     脚本里没有 TTY → 直接中止。修法：自己先把残缺的 `node_modules` 删掉。

  2. **`ERR_PNPM_OUTDATED_LOCKFILE`**
     为绕过第 1 条设了 `CI=true`，而 **`CI` 环境变量会让 pnpm 默认开启 `frozen-lockfile`**。
     包里 `pnpm-lock.yaml` 记的是原机绝对路径（`link:D:/dsh-top-work/plugins/xxx`），
     但 `restore-links.ps1` 已把 `package.json` 改成相对路径（`link:../../linked-plugins/xxx`），
     两边对不上 → pnpm 拒绝更新 lock → 中止。修法：`--no-frozen-lockfile`。

  3. **静默失败**
     以上两次失败，`pnpm install` 的退出码和输出都不会让脚本停下——看起来"跑过了"，
     实际上一个包都没装。修法：跑完硬校验 `node_modules/.pnpm` 的条目数，
     `< 5` 直接红字报失败并打印可复制的手动命令。

  **最终验证**：修完后 `pnpm install` 一次通过——
  ```
  Progress: resolved 54, reused 2, downloaded 54, added 34, done
  26 个插件全部装上（13 个 link/file 指向 .dsh/linked-plugins，13 个从 npm 下载）
  Done in 38.2s using pnpm v11.28.5
  ```

- **端到端验证通过：全新 Windows 10 VM 上主 Harness 迁移包完整可用。**

  最终验证状态（VM `dsh-test-win`，Window 10 22H2，4 vCPU / 4 GB）：

  ```
  存档管理 页面正常打开
  主 Harness  [隔离就绪]  [运行中]
  插件 27    [运行中]
  隔离自检  ✅ 正在运行 C:\dsh-home
            ✅ 版本 @deepseek-ai/dsh-desktop@0.2.2-rc.5
            ✅ 已装插件 27 个（来自 profile desktop）
  ```

  验证过程中额外确认的两件事（不是产品缺陷，但会影响自动化测试脚本）：

  1. **`Start-Process` 启动 Electron 会让它启动即静默退出**（`HasExited=True`、`ExitCode` 空、
     无 stdout/stderr、无崩溃日志）。同样的 exe 从资源管理器双击则完全正常。
     自动化脚本要启动 DSH，必须用 shell 级启动（`explorer.exe` 选中回车 / `cmd start`），
     不能用 `Start-Process`。

  2. **`node_modules/.pnpm` 只有 `lock.yaml` 一项不代表没装**。pnpm v11 把真实依赖放在
     全局 content-addressable store（`%LOCALAPPDATA%\pnpm\store\v11`），
     profile 的 `node_modules` 顶层 60 项硬链接才是有效判据。
     脚本里"`.pnpm` 条目数 < 5 就判失败"这条硬校验需要改成看顶层条目数。

<!-- 计数：5 / 5 -->

## [0.13.0] - 2026-12-08

一批界面清理与小修，攒够 5 条一起发。

- **主 Harness 移除「插件」「市场」页签。** 它就是当前正在跑的这个 DSH，
  插件和市场在 DSH 主界面本来就能看/管，从存档管理再开一个入口是重复的。
  现在主 Harness 只剩「概览」一个页签；真实存档仍保留全部六个。

- **两种封包用不同文件名前缀，一眼分清。** 之前都叫 `harness-*` / `<存档名>-*`，
  用户拿到手分不清是「整个 DSH」还是「一份存档」——而两者用法完全不同。

  | 包类型 | 默认命名 | 自定义时的命名 |
  |---|---|---|
  | 主 Harness | `用户harness-<版本>-<时间戳>.zip` | `用户harness-<你填的名字>.zip` |
  | 存档封包 | `存档包-<存档名>-<时间戳>.zip` | `存档包-<你填的名字>.zip` |

  两处导出界面都加了「文件名」输入框，留空自动生成。自定义名里的
  `\ / : * ? " < > |` 和空格会被替换成 `-`，避免生成非法文件名。

- **主 Harness 只留一个封包按钮，把「仅程序」并进弹窗。**

  原来「封包」和「封包 + 数据」是两个平级按钮，共用 `busy === 'pack'` 状态——
  点其中一个，另一个也会显示"读取中…"，看起来像两个都卡死了。

  现在只剩「封包 + 数据」一个按钮，点开弹窗第一项就是总开关：

  ```
  ☑ 包含用户数据（插件、对话、凭据）
    不勾 = 只打程序本体（约 387 MB）
  ```

  不勾时，下面的插件勾选、插件数据、凭据开关整组隐藏——功能没丢，路径少了一条。

- **打包弹窗里「插件」「插件数据」两个列表滚不动。**

  上一版为了在 `withUserData` 为假时整组隐藏选项，给这一大段套了层
  `display: contents` 的包裹 div。`contents` 会让容器本身不生成盒子、子元素直接参与
  外层 flex 布局——结果两个列表的高度计算塌了，被压成一条缝，滚轮自然没得滚。

  改回普通 `flex column` 容器，并给两个列表补上：
  `minHeight`（保证有可见高度）、`overflowY: auto`、`flexShrink: 0`（防止被 flex 压扁）。

- **「导出到」支持中文目录别名。**

  用户很自然会写「桌面」而不是 `C:\Users\xxx\Desktop`，但中文 Windows 的资源管理器
  显示中文、磁盘上真实目录名是英文，填中文直接被判成相对路径。

  现在 `桌面 / 下载 / 文档 / 图片 / 视频 / 音乐`（及对应英文）会直接解析到
  `%USERPROFILE%` 下的同名目录。真正无法识别的写法，报错里也会提示可以用这些别名。

## [0.12.3] - 2026-12-08

### 修复

- **移除主 Harness 的「导入备份」按钮（点了没反应）。**

  0.12.1 加的这个按钮用 `window.prompt()` 收路径，但 **Electron 的渲染进程不支持
  `window.prompt()`**——调用只会拿到 `null`，代码直接 `return`，用户看到的就是
  "按钮点了不动"。

  与其换成自定义弹窗，不如直接移除：主 Harness 备份的正确用法本来就是
  **解压替换 `.dsh`**（0.12.0 起的包里还自带 `启动 DSH.cmd` 做这件事），
  不需要经过插件。

  后端 `POST /main-harness/import` 接口保留，将来若要接 UI 再用。

### 主 Harness 现在只剩三个按钮

```
刷新    封包    封包 + 数据
```

## [0.12.2] - 2026-12-08

### 修复

- **主 Harness 详情页还挂着「封包 / API 密钥 / 日志」三个不该有的页签。**

  它们点进去只会弹出「主 Harness 不是存档：只能刷新和封包，不支持该操作」——
  因为主 Harness 没有自己的运行时目录、没有 `plugins.json`、也没有运行日志。

  现在主 Harness 只显示三个适用的页签：

  | 页签 | 主 Harness | 真实存档 |
  |---|---|---|
  | 概览 | ✅ | ✅ |
  | 插件 | ✅（读 profile 的 26 个） | ✅ |
  | 市场 | ✅ | ✅ |
  | 封包 | ❌ 已移除 | ✅ |
  | API 密钥 | ❌ 已移除 | ✅ |
  | 日志 | ❌ 已移除 | ✅ |

  主 Harness 真正需要的操作（刷新、封包、封包+数据、导入备份）都在上方按钮条里，一个没少。

## [0.12.1] - 2026-12-08

### 修复

- **导入被截断的 zip 时，报错完全看不懂。**

  实测：用户收到别人发来的主 Harness 备份（554 MB），导入时报

  ```
  ZIP decompression failed (-5): Unknown error
  ```

  bsdtar 的这句话对用户没有任何信息量。实际原因是**文件在传输中被截断**
  （微信传大文件的老问题）：zip 的中央目录在文件末尾，末尾没有 EOCD
  就等于没传完——实测这个包全文件扫 `PK\x05\x06` 出现 **0 次**。

  新增 `checkZipComplete()`：解压前只读文件尾部 64 KB 找 EOCD，
  找不到就直接给出人能看懂的原因：

  > 这个 zip 不完整（554 MB）：文件末尾没有中央目录结束记录，说明传输被截断了。
  > 请让对方用网盘或分卷压缩重发，别直接走聊天软件传大文件。

  只读尾部，不把几百 MB 全读进内存。

### 补充：主 Harness 备份不能走「导入封包」

这两个包类型常被搞混，实测确认：

| | 存档封包 `.dsavepack.zip` | 主 Harness 备份 `harness-*.zip` |
|---|---|---|
| 特征文件 | `pack.json` + `save.dsave.json` | 没有 |
| 内容 | 一份存档的 node 运行时 | 整个 Electron 程序 + 用户数据 |
| 导入方式 | 「导入封包」 | 主 Harness 详情页 →「导入备份」 |

「导入封包」第一道校验就是找 `pack.json`，找不到直接拒绝——这是设计如此。

### 测试

- 新增 `test/zipComplete.test.mjs` 3 条：完整包通过、**截断包必须判失败（事故现场）**、
  文件不存在时放行。
- 总数 47 → **50**。

## [0.12.0] - 2026-12-07

### 新增

- **包里自带启动器 `启动 DSH.cmd`**，解压后双击就能用，不用再手动搬 `.dsh`。

  之前的流程是「解压 → 把 `.dsh` 拖到用户目录 → 双击 exe」，中间那步最容易出错：
  拖错位置、拖进 `.dsh` 里面、把原有配置覆盖掉。

  脚本做的事：

  1. 校验同目录下有 `dsh-home/` 和 `.dsh/`
  2. `%USERPROFILE%\.dsh` 已存在 → **先改名备份成 `.dsh.bak-时间戳`**，再放新的
  3. `xcopy` 部署到 `%USERPROFILE%\.dsh`
  4. `start` 启动 `DeepSeek Harness.exe`

  错误分支全部给明确提示并 `pause`：缺 `.dsh`、缺 exe、备份失败（配置正被占用）、
  复制失败（磁盘空间/杀软拦截）。不会一闪而过让用户不知道发生了什么。

### 实现

- 脚本以 `%~dp0` 为基准，**解压目录放哪都行**（D 盘 E 盘都不影响）
- CRLF 换行 + `chcp 65001`，中文提示在 cmd 里正常显示
- 只在 `includeUserData` 为真时附带（纯程序包没有 `.dsh`，不需要部署）

### 测试

- 新增 `test/launcher.test.mjs` 4 条契约测试：CRLF 换行、关键路径与命令齐全、
  **备份必须发生在部署之前**（不能直接删用户配置）、四个错误分支都有 `pause`。
- 总数 43 → **47**。

## [0.11.0] - 2026-12-07

### 修复

- **解压后没有插件（必须先 `pnpm install` 才能用）。**

  之前把 `.dsh/profiles/*/node_modules` 整片排除了，理由是 pnpm 依赖层有断链、
  bsdtar 会 `Cannot stat`。但实测下来这个理由站不住：

  | 目录 | 实际情况 |
  |---|---|
  | `.dsh/profiles/node_modules`（共享层） | 58 个断链，`.pnpm` 实体目录已空 —— **废弃层** |
  | `.dsh/profiles/desktop/node_modules` | 54 项实体，191 MB，**所有插件本体都在** |

  只有共享层是坏的。各 profile 自己的 `node_modules` 是完好的实体。

  **修复**：
  - 共享层 `.dsh/profiles/node_modules` 整层排除（本来就没内容）
  - 各 profile 的 `node_modules` **保留**——这才是插件本体
  - 里面个别断链（本地 `link:` 插件，如 `dshpcl-workbench`）由新增的
    `findBrokenLinks()` 动态按名排除，不再让整个打包失败

  **实测**：821 MB → **967 MB**（+146 MB），插件条目 13762 条：

  ```
  dsh-ppt              124 条
  @liustack/modlens    290 条
  dsh-blender-plugin  1172 条
  dshpcl-workbench       0 条  ← 本地 link 断链，正确跳过
  ```

  **结果：解压后插件直接可用，不再需要 `pnpm install`。**

- **取消勾选的插件，代码没被一起排除。**

  之前只过滤 `package.json` 的声明，`node_modules` 里的代码还在，
  造成"声明里没有、目录里有"的矛盾状态——行为取决于宿主是读声明还是扫目录。

  现在未勾选的插件**声明和代码都不带**（只排 profile dependencies 里声明过的名字，
  不碰 `acorn`、`argparse` 这类传递依赖）。

  **实测**：只勾 `dsh-ppt` + `dsh-comfyui` 时，
  `dsh-vm-control` / `dsh-blender-plugin` / `dsh-context` 均为 0 条，
  传递依赖 `acorn`（13 条）、`argparse`（18 条）正常保留。

### 测试

新增 2 条（断链识别、目录不存在容错）。总数 41 → **43**。

## [0.10.1] - 2026-12-07

针对 0.10.0 实测报告（用户反馈）的四个问题。

### 修复

- **P1（安全）`includeSecrets: false` 的脱敏范围严重不足。**

  原来只排除 `.credentials.yaml` 一个文件。实测用户环境里还有：

  | 文件 | 内容 |
  |---|---|
  | `.dsh/bizyair.key` | 第三方 API Key（`sk-` 开头） |
  | `.dsh/dsh-console-token.json` | DSH 控制面会话令牌 |
  | `.dsh/dsh-console-devices.json` | 设备登记 |

  用户按文档以为「不带凭据」，实际上把 **API 余额和控制权** 一起发了出去。

  改为按名单排除：

  ```
  .dsh/.credentials.yaml
  .dsh/*.key
  .dsh/*.pem
  .dsh/*.token
  .dsh/*credentials*
  .dsh/*secret*
  .dsh/dsh-console-*.json
  ```

  **实测**：造了 `bizyair.key` / `dsh-console-token.json` / `dsh-console-devices.json`
  三个假凭据后打包，三个全部不在包里；普通文件
  （`dsh-windows-mcp.settings.json`、`.anonymous-user-id`）照常保留。

- **P2（功能）HTTP 路由未透传 `dataPlugins`。**

  `POST /main-harness/export` 调用 `packMainHarness()` 时漏了这个参数，
  于是界面上的「插件数据勾选」在 HTTP 路径上**完全不生效**，恒为"全不带"。

- **P3（文案）`restoreHint` 与 `layout.app` 名字对不上。**

  `layout.app` 是实际目录名（`DeepSeek Harness/`），提示里却写死 `dsh-home`，
  用户按提示找不到那个文件夹。改为直接引用 `layout.app` 的值。

- **P4（门检）`verifyPack` 对 `unpacked = 0` 放行。**

  判据写成 `unpackedInPack > 0 && unpackedInPack < 1000`——当 unpacked
  **一条不剩**（正是最坏情形）时计数为 0，条件不成立，直接放行。

  改为用**源目录实际条目数**做基准，要求包内 ≥ 90%：

  ```js
  const expectUnpacked = countUnpackedEntries(installDir)
  if (unpackedInPack < Math.floor(expectUnpacked * 0.9)) → 判失败
  ```

  没有基准时（老调用）也不再用 `> 0`：低于 100 条即判失败。

### 测试

- 新增 2 条：`unpacked` 全漏必须失败（复刻这次漏掉的情形）、
  给了基准时漏一半按 90% 卡。
- 总数 39 → **41**。

## [0.10.0] - 2026-12-07

### 修复（严重，会让封包完全不可用）

- **导出的封包缺少程序自带的 unpacked 依赖，目标机双击直接崩溃。**

  **事故**：第一个用户把包拷到新电脑，双击 `DeepSeek Harness.exe`，宿主在 startup
  阶段致命退出，窗口根本没起来（渲染器零输出、插件日志为空）。

  **根因**：0.6.0 加排除规则时图省事写了「任意层级的 node_modules」通配，
  本意只是排除 `~/.dsh` 下 pnpm 断链的依赖，结果把程序自带的也排掉了：

  | 被误排除 | 体积 | 说明 |
  |---|---|---|
  | `resources/app.asar.unpacked/` | 259 MB / 1666 文件 | 归档索引里标 `unpacked: true` 的实体 |
  | `resources/runtime/**/node_modules` | runtime 的一部分 | 内嵌运行时的依赖 |

  Electron 读到 `unpacked: true` 的条目会**重定向到外部实体**，实体缺失就 ENOENT。
  崩在 `koffi`（`@deepseek-ai/dsh-win32-process` 的依赖）——宿主 BFS 依赖图时
  第一个读到它，而 `catch` 里它不在 skippedBundles 白名单，异常一路抛成
  `DesktopHostFatalError`，startup 阶段直接退出。

  **实际交付出去的是不到 30% 的 resources**：只有 `app.asar`（200 MB），
  丢了 259 MB 的 unpacked 与 271 MB 的 runtime。

  **修复**：排除规则精确到 `.dsh` 下，程序目录**整树镜像，一个文件都不挑**：

  ```
  --exclude .dsh/profiles/node_modules
  --exclude .dsh/profiles/node_modules/*
  --exclude .dsh/profiles/*/node_modules
  --exclude .dsh/profiles/*/node_modules/*
  ```

### 新增

- **打包后门检 `verifyPack()`**：不通过就当打包失败，绝不出货。

  三项骨架必须存在：

  - `resources/app.asar`
  - `resources/app.asar.unpacked/`
  - `resources/runtime/`

  再加一条数量级检查：`app.asar.unpacked` 条目数必须 > 1000
  （完整安装约 1993 条目 = 1666 文件 + 目录）。低于这个量级说明又被排掉了。

### 实测

```
修复前: 387 MB  unpacked 0 条      缺 app.asar.unpacked / runtime
修复后: 387 MB  unpacked 1993 条   三大骨架齐全
        koffi/package.json ✅
        libreoffice-kit-win32-x64 909 条 / swc/helpers 547 条 / fontkit 138 条 / koffi 100 条
        resources/runtime 6729 条（≈6144 文件 + 目录）
```

### 测试

- 新增 `test/verifyPack.test.mjs` 3 条：残缺包判失败（事故现场复刻）、
  完整包通过、unpacked 条目过少仍判失败。
- 总数 36 → **39**。

## [0.9.3] - 2026-12-07

### 修复

- **导出到磁盘根目录（`E:\`）报 `EPERM: operation not permitted, mkdir 'E:\'`。**

  0.9.2 放开了根目录的路径校验，但下一步 `mkdir(dir, {recursive:true})` 又栽了：
  Windows 上对**已存在的盘根**调这个会抛 EPERM——`recursive` 本该"存在就跳过"，
  但盘根是设备路径，走的是不同分支。

  新增 `ensureDir()`：**先判存在性**，存在直接返回；创建失败但目录确实在也放行。
  两处导出（主 Harness / 存档封包）统一改用它。

  实测导出到 `E:\`：成功，387 MB，79.8 秒。

### 测试

- 新增 2 条：`ensureDir` 对已存在的根目录不抛错（回归用例）、不存在时创建且可重复调用。
- 测试总数 34 → **36**。

## [0.9.2] - 2026-12-07

### 修复

- **填磁盘根目录（`E:\`、`F:\`、`D:\`）会被误判成「导出目录不合法」。**

  0.9.0 引入自定义导出目录时，用 `resolve(dir, '..') === dir` 来判断路径穿越——
  但磁盘根目录的上级就是它自己，于是根目录全被拒了。

  这行判断本来就没必要：`isAbsolute` 已经保证是绝对路径，根目录是完全合法的导出目标。
  删掉后 `E:\` 正常可用；系统目录黑名单（`C:\Windows`、`C:\Program Files` 等）不受影响。

### 测试

- 新增 `test/exportDir.test.mjs` 5 条：根目录合法（回归用例）、普通绝对路径通过、
  相对路径拒绝、系统目录拒绝、留空走默认。
- 测试总数 29 → **34**。

## [0.9.1] - 2026-12-07

### 文档

- **README 重写成「怎么用」优先。** 原来一打开就是「装」，用户不知道这东西能干嘛、包该怎么用。

  现在第一屏是「30 秒判断你该看哪一段」，四个场景直接跳到对应章节：

  | 场景 | 章节 |
  |---|---|
  | 收到备份包（几百 MB），要跑起来 | **A. 解压就能用** — 5 步，含必做的 `pnpm install` |
  | 收到存档封包（几十 MB），要导入 | **B. 导入存档封包** — 从菜单点到按钮的 6 步 |
  | 想把自己配好的环境发给别人 | **C. 打包给别人** — 含弹窗示意图和三个默认值为什么这样设 |
  | 要装这个插件 | **D. 安装** — 三种方式 |

- 每个场景都写清「放哪、点什么、注意什么」，路径给具体例子
  （`D:\DeepSeek Harness\`、`C:\Users\<你的用户名>\.dsh`）。

- 新增「**存档封包 vs 主 Harness 备份**」对照表 —— 这两个最常被搞混：
  一个是几十 MB 的运行时（走「导入封包」），一个是几百 MB 的整个程序（直接解压）。

- 技术细节（HTTP 面、平台矩阵、测试）挪到文末，不再挡在开头。

### 说明

纯文档更新，代码无变化。发这个版本是为了让 tgz 里的 README 与 GitHub 首页一致。

## [0.9.0] - 2026-12-07

### 新增

- **导出目录自己定。** 两处都加了「导出到」输入框：

  | 位置 | 控件 |
  |---|---|
  | 主 Harness →「封包 + 数据」弹窗 | 「导出到」输入框 |
  | 存档 →「封包」页签 | 「导出到」输入框 |

  留空 = 默认 `<savesDir>/exports`；填绝对路径 = 导出到指定位置，**不存在会自动创建**。

### 安全

放开"写出 savesDir 之外"是用户明确要求的，但挡掉了最危险的目标：

- 只接受**绝对路径**（相对路径直接拒绝，并提示正确写法）
- 拒绝系统目录：`C:\Windows`、`C:\Program Files`、`C:\Program Files (x86)`、`C:\ProgramData`
- 自定义目录时跳过 `savesDir` 约束；**默认目录仍走原校验**，两种模式互不影响

### 接口

```
POST /dsh-encapsulation/main-harness/export   { ..., outDir?: string }
POST /dsh-encapsulation/pack/export           { ..., outDir?: string }
```

### 测试

29 / 29 通过（目录解析的边界情况单独验证过：空值走默认、相对路径拒绝、系统目录拒绝、正常绝对路径通过）。

## [0.8.1] - 2026-12-07

### 修复

- **包内 `backup.json` 的恢复提示写错了**：说「`.dsh` 需改名放到用户主目录」——
  它本来就叫 `.dsh`，直接移动即可，"改名"这一步会让人困惑。

  新提示把两件事分开讲清楚：
  1. `dsh-home` 整个文件夹放**任意位置**（便携，双击 exe 即用，无需安装）
  2. `.dsh` 整个文件夹移到**用户主目录** `C:\Users\<你的用户名>\`（位置固定，程序写死读这里）
  3. 插件依赖不在包内，首次运行前 `pnpm install` 重建

## [0.8.0] - 2026-12-07

### 新增

- **打包时弹出选择界面，逐个勾选要带的插件（默认全选）。**

  分享给别人的包不必带上全部 26 个插件。点「封包 + 数据」后弹窗里分三块：

  | 区块 | 默认 | 作用 |
  |---|---|---|
  | **插件声明** | ✅ **全选** | 取消的不会写进 profile 的 `package.json`，对方 `pnpm install` 时也不会装 |
  | **插件数据** | ❌ 全不选 | 插件自己的设置（可能含用户填的 API Key） |
  | **凭据** | ❌ 不带 | `.credentials.yaml`，单独开关 + 明文警告 |

  另有「全选 / 全不选」快捷键。`dsh-encapsulation` 永远保留——去掉后对方装完打不开「存档管理」。

### 实现

- 新增 `buildFilteredProfilePackage()`：生成只声明选中插件的 `package.json`，
  `dsh.profile.bundles`（DSH 内核装配顺序）原样保留，动它会整个 profile 起不来。
- 打包时把过滤版放进 staging，与原文件**同路径**进包，解压时后者覆盖前者。
- 实测 bsdtar 和 PowerShell `Expand-Archive` 都会覆盖，过滤版确实生效。

### 踩到的坑

`--exclude` 是**全局模式匹配**——用它排除原 `package.json` 时，
staging 里那份**同路径**的文件也被一起排掉了，结果包里一份都没有。
改成两份都进包、靠解压覆盖解决。

### 接口

```
POST /main-harness/export
  { includeUserData, plugins?: string[], dataPlugins?: string[], includeSecrets?: boolean }

GET  /main-harness/data-options  → { plugins: [{ name, bytes }] }
```

`save.declaredPlugins` 一并返回给界面做勾选列表。

### 测试

29 / 29 通过。

## [0.7.0] - 2026-12-07

### 新增

- **打包主 Harness 时逐个勾选要带的插件数据**，避免把别人插件里填的 API Key 带走。

  插件自己的设置（用户在那个插件的设置页里填的 Key）落在 `~/.dsh/data/<插件名>/`。
  v0.6.0 是全量带走，存在泄露风险。现在改成**白名单制**：

  | 内容 | 默认 | 控制方式 |
  |---|---|---|
  | 程序本体 | ✅ 带 | 无（就是迁移的主体） |
  | 插件配置 / 会话 `profiles` `sessions` | ✅ 带 | 无 |
  | 插件数据 `data/<插件>` | ❌ **一个都不带** | 界面逐个勾选 |
  | API 凭据 `.credentials.yaml` | ❌ **不带** | 单独开关 + 强警告 |

- 主 Harness 详情页新增「打包时带上哪些插件数据」区：列出 `data/` 下每个插件及其体积，
  默认全部不勾。

- `backup.json` 增加审计字段：`plugins`（实际带了哪些）、`includeSecrets`（是否含明文凭据）。
  拿到一个包就能看出它里面有没有秘密。

### 接口变化

```
POST /dsh-encapsulation/main-harness/export
  { includeUserData, plugins?: string[], includeSecrets?: boolean }

GET  /dsh-encapsulation/main-harness/data-options   → { plugins: [{ name, bytes }] }
```

`plugins` 不传或不是数组 = 整个 `data/` 都不带（最安全的默认值）。

### 同时排除

`market-cache.json`（几 MB 到十几 MB 的市场索引缓存，纯可重建；
描述文字里还会出现 `api_key` 之类的字样，容易被误判成真密钥）。

### 验证

实测「只勾 dsh-encapsulation、不勾凭据」：

```
.credentials.yaml     出现 0 次     ← 已排除
data/dsh-encapsulation 1 条         ← 勾选的带了
data/dshpcl-workbench  0 条         ← 未勾选，排除
backup.json           plugins=["dsh-encapsulation"], includeSecrets=false
```

### 测试

新增 2 条（插件数据枚举、无 data 目录容错）。总数 27 → **29**。

## [0.6.0] - 2026-12-07

### 新增

- **主 Harness 可以连用户数据一起打包**，用于整机迁移。

  | 按钮 | 内容 | 体积 / 耗时 |
  |---|---|---|
  | 封包 | 仅程序本体 | 387 MB / 28.6 s |
  | 封包 + 数据 | 程序 + profile / 会话 / 凭据 | **729 MB / 30.9 s** |

  包里带一份 `backup.json` 说明结构与恢复要点，解压后照它做即可。

- **新增导入接口** `POST /dsh-encapsulation/main-harness/import`
  - 解压到 `~/dsh-restore-<时间戳>/`，**绝不覆盖当前 `~/.dsh`**
  - 只接受本机路径（几百 MB 的包走 base64 不现实）
  - 也可以直接在资源管理器里解压，效果一样

### 修复（开发过程中撞到的）

- `bsdtar` 遇到 pnpm 的断链（`profiles/node_modules/accepts` 之类）会 `Cannot stat` 然后**整体失败**，
  而且它不支持 `--ignore-failed-read`。改为**排除所有 `node_modules`**：
  这些依赖本来就能在新机器上 `pnpm install` 重建，带上它们只会让打包必失败。

### 排除项（essential 模式）

```
dsh-runtimes/   522 MB   运行时缓存，新机重装
cache/           79 MB   缓存
logs/            —       日志
dsh-ops/        108 MB   终端历史
*/node_modules   —       pnpm 依赖，可重建（且有断链）
```

### 恢复流程

```
1. 新机器：装好 DSH，再装 dsh-encapsulation 插件
2. 解压备份 zip → dsh-home/ + .dsh/ + backup.json
3. dsh-home 放任意位置，双击 DeepSeek Harness.exe 即可运行
4. .dsh 关掉 DSH 后替换到用户主目录（Windows: C:\Users\<你>\.dsh）
5. node_modules 被排除了，进 profile 目录 pnpm install 重建
```

### 测试

27 / 27 通过。

## [0.5.1] - 2026-12-07

### 修复

- **主 Harness 的版本号显示成 `unknown@unknown`。**
  Electron 会给 `fs` 打补丁，把任何以 `.asar` 结尾的路径当成**归档内部**来解析，
  于是 `openSync('.../app.asar')` 根本读不到这个文件本身。
  现在优先使用 Electron 自带的 `original-fs`（未打补丁的原始实现），
  纯 node 环境下回退普通 `fs`；另外给路径加 `\\?\` 长路径前缀做双保险。

- **主 Harness 的插件数一直是 0。**
  主 Harness 的插件清单在 **profile** 的 `~/.dsh/profiles/<name>/dependencies` 里，
  不在 `savesDir`，原来那条路没接。
  现在扫描 profile（以「装了本插件」为锚点认定当前 profile），
  排掉 `@deepseek-ai/*` 内核包后统计——本机实测识别出 **26 个**第三方插件。

### 测试

- 新增 2 条：插件筛选（内核包排除、三个第三方保留）、无 profile 时返回空集不抛错。
- 测试总数 25 → **27**。

## [0.5.0] - 2026-12-07

### 新增

- **主 Harness 出现在存档列表里。** 列表顶部固定一条「主 Harness」——就是你正在用的这个 DSH
  本身（登录 DeepSeek 账号的那个），不用再去猜它是谁、版本多少、装在哪。

  | 操作 | 是否可用 |
  |---|---|
  | 刷新 | ✅ 重新探测版本与安装目录 |
  | 封包 | ✅ 导出整套安装（复用 0.4.0 的整包导出） |
  | 启动 / 停止 | ❌ 它本来就是运行中的那个进程 |
  | 改名 / 删除 | ❌ 它不是存档，没有 `*.dsave.json` |
  | 安装运行时 | ❌ 它就是运行时本体 |

  非 Windows 或非 Electron 打包版时**这条不会出现**，不会给用户一个点不动的假条目。

### 实现

- `lib/mainHarness.js` 新增 `MAIN_HARNESS_ID`、`mainHarnessRow()`、`mainHarnessDetail()`
- `lib/routes.js`
  - `/saves` 在真实存档之前插入主 Harness 行
  - `/save?id=__main__` 返回它的详情
  - **`loadSave()` 拒绝 `__main__`** —— 所有写操作都经过它，一处拦截覆盖启动/停止/改名/删除/装运行时/装插件
- `client.js` 加 `isMain` 分支：只渲染「刷新」「封包」，并补一行说明文字

### 测试

- 新增 2 条契约测试：能力白名单必须是 `['refresh','pack']`、详情形状够界面渲染。
- 测试总数 23 → **25**。

## [0.4.0] - 2026-12-07

### 新增

- **导出主 Harness 整包（仅 Windows）**：把当前正在运行的**整个 DSH 安装**（Electron 应用）
  打成 zip 带走。实测 **1.1 GB → 387 MB，约 29 秒**，解压得到一个干净的 `dsh-home/` 目录。
  - `GET  /dsh-encapsulation/main-harness` — 探测是否支持、产品名、版本号、安装目录
  - `POST /dsh-encapsulation/main-harness/export` — 执行导出到 `<savesDir>/exports/`
  - 新增 `lib/mainHarness.js`：
    - 用 `process.execPath` 定位安装目录（比读注册表稳，不依赖安装路径）；
    - 直接解析 `app.asar` 的二进制头读版本号（不引入 asar 工具，零依赖）；
    - 用 Windows 自带 `bsdtar -a` 打包，运行中的 exe/dll 照常可读（Windows 只锁写不锁读）。
  - 非 Windows 明确拒绝并说明原因，不做"假装成功"的降级。

### 说明

- 这是「整包」不再是「存档封包」：导出的是 Electron 应用本体，**只能在 Windows 上运行**。
  跨平台迁移仍应用存档封包（导的是 node 运行时，目标机自己装）。
- 导出的是程序本体，用户数据（`~/.dsh` 下的 profile / 会话 / 插件）不在其中。

### 测试

- 新增 `test/mainHarness.test.mjs` 4 条：非 Windows 拒绝、非 Electron 拒绝、
  真实 Electron 布局识别、`app.asar` 解析对损坏/缺失文件返回 null 而不抛错。
- 测试总数 19 → **23**。

## [0.3.0] - 2026-12-06

### 修复

- **Linux 上导入 `.zip` 封包不再依赖外部 `unzip`。**
  原先 `lib/platform.js` 在 Linux 分支把 zip 交给外部 `unzip` 命令，
  但干净的 Ubuntu / Debian / Alpine / 容器镜像默认都不带它（实测报 `unzip: command not found`），
  导致**跨平台导入 Windows/macOS 导出的 `.dsavepack.zip` 必然失败**。
  现在改由新增的 `lib/zip.js` 用 `node:zlib` 进程内解压，零外部依赖。

### 新增

- `lib/zip.js`：零依赖 zip 读写。
  - `extractZip()` 支持 store(0) 与 deflate(8) 两种压缩方法，遍历中央目录；
  - 路径穿越防护：拒绝绝对路径、盘符、`..`，落点必须仍在目标目录内；
  - 遇到 ZIP64 明确报错，不会静默解出半个包。
  - `createZip()` 供测试造包（支持 store / deflate）。

### 测试

- 新增 `test/zip.test.mjs`：4 条用例（store 解压、deflate 解压、路径穿越拒绝、非 zip 明确报错）。
- `test/pack.test.mjs` 里造「假封包」的方式从 `tar -a` 改为 `createZip()`。
  原因：GNU tar 的 `-a` 只认 gz/bz2/xz，对 `.zip` 会写出一个改名的 POSIX tar，
  在 Linux 上使该用例根本没测到「有效 zip 但缺 pack.json」这条路径。
- `test/platform.test.mjs` 的断言由「Linux 走 unzip」改为「Linux 走 Node 原生、不调外部命令」。
- **测试总数 15 → 19。**

### 验证

- Windows 11 + Node v24.20.0：19/19 通过。
- Ubuntu 24.04.5 LTS（VMware 虚拟机）+ Node v22.23.5：19/19 通过。

## [0.2.0] - 2026-12-06

- 初始版本：存档隔离自检、运行时安装与启停、插件装载、市场、封包导入导出、存档密钥。

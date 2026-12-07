# dsh-encapsulation

左侧菜单里多一个「存档管理」面板，用来管**多套互相隔离的 DeepSeek Harness 环境**。

一份**存档** = 一个独立实例：它有自己的 `DSH_HOME`、工作区、端口和插件清单，互不干扰。
面板里能看这层隔离是否就绪、给这个实例装/停插件、起停它自己的 Harness，
还能把整套环境（含运行时、插件依赖、甚至对话记录）打包成一个文件带到别的机器。

适合这些场景：

- 想同时跑几套 DSH，各自装不同的插件组合，互不污染
- 想把某个配好的环境原样备份/迁移到另一台机器
- 想把某个插件装进一个隔离实例里试，而不是装进主 Harness

## 装

在 DSH 的「插件 → 添加插件 → 本地目录」选这个目录，
或在有 `dsh` 命令的终端里：

```
dsh plugin --profile desktop add file:/path/to/dsh-encapsulation
```

装完**刷新一次页面**（Ctrl+R），左侧「全局面板」里就会出现「存档管理」。

## 它读什么

| 数据 | 来源 |
|---|---|
| 存档列表 / 详情 | `<savesDir>/*.dsave.json`（真实解析，宽容降级） |
| 隔离五条 | `isolationOf()`：工作区 / 实例根 / 端口 / daemon / 运行时 |
| 插件清单 | `<savesDir>/<id>/plugins.json`（装 / 停 / 删写这里） |
| 市场 | `marketIndexUrl`（默认 awesome-dsh-plugin.com），失败回退本地缓存 |
| 运行时 | `<harness.entry>` 起 `node <entry> --port <auto> --no-open`，`DSH_HOME` 与工作区都在存档内 |
| 日志 | `<savesDir>/<id>/logs/run-*.log` |

默认 `savesDir` 是 `~/.dsh/pcl/saves`，可用 `cordis.patch.yml` 的 `savesDir`
或环境变量 `DSH_PCL_SAVES_DIR` 改。

## 列表里那条「主 Harness」是什么

打开「存档管理」，列表**最上面**固定有一条「主 Harness」——就是你正在用的这个 DSH 本身
（登录 DeepSeek 账号的那个）。它不是存档，所以只给你两个操作：

| 操作 | 说明 |
|---|---|
| **刷新** | 重新探测版本与安装目录 |
| **封包** | 导出整套安装（见下一节，约 390 MB） |

启动、停止、改名、删除、安装运行时**一律不提供**——它本来就是正在跑的进程，
也没有 `*.dsave.json`，改了名或删掉只会让界面骗人。

非 Windows 或非 Electron 打包版（比如从 npm 装的纯 node 版）**这条不会出现**。

## 把整个 DSH 搬到另一台机器

主 Harness 那条有两个封包按钮：

| 按钮 | 内容 | 体积 / 耗时 |
|---|---|---|
| **封包** | 仅程序本体 | 387 MB / 28.6 s |
| **封包 + 数据** | 程序 + profile / 会话 / 凭据 | 729 MB / 30.9 s |

产物在 `<savesDir>/exports/`，包里带一份 `backup.json` 说明结构与恢复要点。

### 恢复流程（新机器）

解压出来是两样**独立**的东西，别混：

```
dsh-home/      ← 程序本体，放哪都行
.dsh/          ← 用户数据，位置固定
backup.json    ← 说明文件，可删
```

**① `dsh-home/` —— 任意位置**

Electron 便携目录，不写注册表、不依赖绝对路径。放 `D:\DeepSeek Harness\` 或任何地方，
双击里面的 **`DeepSeek Harness.exe`** 就起来，不需要安装。

三个建议：别放 `C:\Program Files`（权限麻烦）、路径别太长（Windows 260 字符限制）、
尽量别用中文路径（出问题时最难排查）。

**② `.dsh/` —— 固定位置**

必须放到 `C:\Users\<你的用户名>\.dsh`。这个路径是程序写死读的，放别处会当成全新安装。
目标机器已有 `.dsh` 的话，**先备份再替换**。

**③ 重建依赖**

```bash
1. 解压备份 zip
2. dsh-home/  → 移到你想要的位置
3. .dsh/      → 移到 C:\Users\<你的用户名>\
4. 双击 dsh-home/DeepSeek Harness.exe
5. cd ~/.dsh/profiles/<profile> && pnpm install
```

第 5 步别漏——`node_modules` 不在包里，不重建依赖插件是空壳。

也可以调接口导入，它会解压到 `~/dsh-restore-<时间戳>/`，**不会覆盖你当前的 `~/.dsh`**：

```
POST /dsh-encapsulation/main-harness/import   { "path": "D:/backup.zip" }
```

### 导出到哪可以自己定

主 Harness 的弹窗和存档的「封包」页签都有「导出到」输入框：

- **留空** → 默认 `<savesDir>/exports`
- **填绝对路径**（如 `F:\DSH备份`）→ 导出到那里，不存在会自动创建

只接受绝对路径，并且拒绝 `C:\Windows`、`C:\Program Files` 这类系统目录。

### 分享给别人时只带他需要的插件

点「封包 + 数据」会弹出一个选择界面：

| 区块 | 默认 | 说明 |
|---|---|---|
| **插件声明** | ✅ **全选** | 取消的不会写进 `package.json`，对方 `pnpm install` 时也不会装 |
| **插件数据** | ❌ 全不选 | 插件自己的设置，可能含你填的 API Key |
| **凭据** | ❌ 不带 | `.credentials.yaml`，勾了会明文打包 |

有「全选 / 全不选」按钮。`dsh-encapsulation` 本身永远保留——否则对方装完打不开「存档管理」。

对方拿到包后按 `package.json` 里的声明装插件，没勾的插件他根本不会看到。

### 别把别人的 API Key 带走

插件自己的设置（你在某个插件的设置页里填的 Key）落在 `~/.dsh/data/<插件名>/`。
所以打包时**默认一个插件数据都不带**，界面上给你一个列表，勾哪个带哪个：

| 内容 | 默认 |
|---|---|
| 程序本体 | ✅ 带 |
| 插件配置 / 对话 `profiles` `sessions` | ✅ 带 |
| 插件数据 `data/<插件>` | ❌ 一个都不带（逐个勾选） |
| API 凭据 `.credentials.yaml` | ❌ 不带（单独开关 + 明文警告） |

打包完在 `<savesDir>/exports/` 的 zip 里有 `backup.json`，能直接看出这份包带了什么：

```json
{
  "plugins": ["dsh-encapsulation"],   // 实际带入的插件数据
  "includeSecrets": false              // 有没有明文凭据
}
```

接口层面同样受控：

```
POST /dsh-encapsulation/main-harness/export
  { "includeUserData": "essential", "plugins": ["dsh-comfyui"], "includeSecrets": false }

GET  /dsh-encapsulation/main-harness/data-options   → { plugins: [{ name, bytes }] }
```

`plugins` 不传 = 整个 `data/` 都不带。

### 为什么不能走「导入封包」

「导入封包」只认存档封包（必须含 `pack.json` + `save.dsave.json`，`format === 'dshpcl.pack/1'`）。
主 Harness 备份是**整程序 + 用户数据**，结构完全不同——导入会立刻报「这个压缩包里没有 pack.json」。
两者用途不同：存档封包迁移一份隔离环境，主 Harness 备份迁移整个安装。

### 注意

- 只支持 Windows（Electron 包不能跨平台）
- 导出的是**程序 + 你选的用户数据**；`dsh-runtimes` / `cache` / `logs` / `dsh-ops` / 所有 `node_modules` 都被排除，它们要么可重建，要么会让打包失败（pnpm 断链）

## 导出主 Harness（仅 Windows）

除了导出**存档**，还能把**当前正在运行的整个 DSH 安装**打包带走。

```
POST /dsh-encapsulation/main-harness/export
GET  /dsh-encapsulation/main-harness          # 先问支不支持、版本多少
```

实测：**1.1 GB → 387 MB，约 30 秒**，解压后是一个干净的 `dsh-home/` 目录，双击 exe 即用。
产物落在 `<savesDir>/exports/harness-<版本>-<时间戳>.zip`。

它和「存档封包」的区别，别混用：

| | 存档封包 | 主 Harness 整包 |
|---|---|---|
| 导的是什么 | 存档里的 **node 运行时** | **Electron 应用本体**（exe + asar + dll） |
| 体积 | 几十 MB | ~390 MB |
| 跨平台 | ✅ 目标机自己装运行时 | ❌ Windows 包只能在 Windows 上跑 |
| 适用 | 迁移一份隔离环境 | 把整套程序搬到另一台 Windows |

**限制（有意为之）**：

- **仅 Windows**。其他平台的安装形态不同，没有适配，接口会直接返回原因而不是假装成功。
- 导出的是**程序本体**。用户数据（`~/.dsh` 里的 profile、会话、插件）不在里面，要迁移得单独复制。
- 打包期间会持续读 1 GB 的磁盘，机器会明显变慢 30 秒左右。
- 运行中的 exe/dll 能被正常读取（Windows 只锁写不锁读），所以不需要先关掉 DSH。

## HTTP 面（Host 半）

全部挂在 `/dsh-encapsulation/` 下，只服务本机同源页面：

```
GET  /dsh-encapsulation/status
GET  /dsh-encapsulation/saves
GET  /dsh-encapsulation/save?id=
POST /dsh-encapsulation/save/create | rename | delete
GET  /dsh-encapsulation/plugins?id=
POST /dsh-encapsulation/plugins/toggle | remove | install
GET  /dsh-encapsulation/market?query=&refresh=1
GET  /dsh-encapsulation/harness/status
POST /dsh-encapsulation/harness/start | stop
GET  /dsh-encapsulation/log?id=
GET  /dsh-encapsulation/paths?id=
```

## 边界

- 存档本体只在「新建 / 改名 / 删除」三个显式动作里写。
- 插件装载只写 `plugins.json`，不碰 `*.dsave.json`。
- 所有路径都在 `savesDir` 内，越界请求直接拒绝。
- 启动运行时是真进程（自己的 DSH_HOME / 工作区 / 端口），可停止（Windows 整棵进程树）。

## 封包（导出 / 导入）

「封包」是一个 zip，扩展名 `.dsavepack.zip`，里面固定有 `pack.json`、`save.dsave.json`、`plugins.json` 与 `dsh-home/`；勾选后还会带 `harness/`（运行时本体）和 profile 的 `node_modules`。

导出选项：运行时本体 / 插件依赖 / 对话记录（sessions 与附件）/ API 密钥。

- 导出落在 `<savesDir>/exports/<存档名>-<时间戳>.dsavepack.zip`
- 导入直接认 zip：有 `pack.json` 且 `format === dshpcl.pack/1` 即认作封包；撞 id 自动加 `-2` 后缀，隔离前缀按新 id 重写
- 导入来源两种：浏览器选文件（≤200 MB，base64 上传）或本机路径（只写文件名时在 `exports/` 下找，绝对路径须在 savesDir 内）

```
GET  /dsh-encapsulation/pack/list
POST /dsh-encapsulation/pack/export   { id, includeRuntime, includeDeps, includeSessions, includeSecrets }
POST /dsh-encapsulation/pack/import   { path } 或 { fileName, dataBase64 }
```

## 给别人用

### 三种安装方式

```bash
# 1) 本地目录（开发用，改文件即时生效）
dsh plugin --profile desktop add file:D:/path/to/dsh-encapsulation

# 2) 打包成 tgz 分发（推荐）
cd dsh-encapsulation && npm pack
dsh plugin --profile desktop add file:/path/to/dsh-encapsulation-0.3.0.tgz

# 3) 发布到 npm 后
dsh plugin --profile desktop add dsh-encapsulation
```

也可以在 DSH 的「插件 → 添加插件 → 本地目录」里选目录安装。装完刷新页面，左侧出现「存档管理」。

### 首次使用（从零到能对话）

1. 打开「存档管理」→「新建存档」——默认落在 `~/.dsh/pcl/saves`（可用环境变量 `DSH_PCL_SAVES_DIR` 或 patch 里的 `savesDir` 改）
2. 选中存档 →「安装运行时」→ 填版本（`latest` 或具体版本如 `0.2.2-rc.5`）
   会在 `<存档>/harness` 里 `pnpm add @deepseek-ai/dsh`，并把入口写回存档定义；遇到 pnpm 拦 postinstall 会自动放行 dsh 自带的原生依赖后重试
3. 「启动」——自动拉起该存档的 Harness 并打开浏览器；「API 密钥」页把 `DEEPSEEK_API_KEY` 填进存档
4. 之后想带走整套环境：存档 →「封包」导出；到新机器「封包 → 导入」直接还原

### 要求与边界

- **DSH** ≥ 0.2.1-rc.1（`engines.dsh`）；**Node** ≥ 22（宿主的 Node 即可）
- **pnpm** 在 PATH 里：安装运行时、装插件到存档、主 Harness 安装都走它
- 平台：Windows 完整（`tar.exe` 打封包、`taskkill` 收进程树、`rundll32` 开浏览器）；
  **Linux 已实测**（Ubuntu 24.04.5 + Node 22.23.5：测试 19/19、`selfcheck.mjs` 7 项全绿）；
  macOS 走 `open`，darwin 分支由 `platform.test.mjs` 注入覆盖，**未在真机实测**
- Linux 前置：`pnpm` 与 `xdg-open`（`apt install xdg-utils`）需自行装好，
  `node scripts/selfcheck.mjs` 会逐项告诉你缺什么
- HTTP 面只挂在宿主 web server 的 `/dsh-encapsulation/*`，校验同源、只接受本机地址；不对外网开放
- 会写：`<savesDir>/…`、`<savesDir>/exports/…`、`<存档>/dsh-home/…`；会起进程：存档的 Harness、pnpm
- 「安装到主 Harness」调用宿主 `pluginManager.installBundle`，等同在插件页点安装

## 自检与测试

```bash
node scripts/selfcheck.mjs   # 这台机器能不能用：node / tar / pnpm / 平台命令
npm test                     # 19 项：封包往返、密钥默认不带、client 契约、三平台命令分支、zip 解压器
```

`npm test` 覆盖：

- 封包默认**不含** `.credentials.yaml` 与会话（解包后逐文件断言），勾选后才带
- 导出 → 导入的 id 重写（`t1` → `t1-2`，workspace/runtimeRoot 前缀跟着改）
- 非封包 zip 被明确拒绝
- 本插件不能装进存档（防套娃）
- client bundle 的模块 id / slot 注册 / 顶层渲染
- `tar` / `taskkill` / `rundll32|open|xdg-open` / `pnpm` 在 win32 / darwin / linux 三态下的命令与参数
- 包内任何文件都不含真 API Key 字面量（`sk-` + 20 位以上），且前后端默认值都是「不导出密钥」

## 平台矩阵

| 能力 | Windows | macOS / Linux |
|---|---|---|
| 启动/停止运行时 | `taskkill /T /F` ✅实测 | `kill -TERM` ✅单测 |
| 打开实例界面 | `rundll32 url.dll,FileProtocolHandler` ✅实测 | `open` / `xdg-open` ✅单测 |
| 封包容器 | `.dsavepack.zip`（bsdtar）✅实测 | Linux 用 `.dsavepack.tar.gz`（GNU tar 不能写 zip）✅实测；导入 `.zip` 走 **Node 原生解压**（`lib/zip.js`，**不需要 `unzip`**）✅实测 |
| 装运行时/插件 | `cmd /c pnpm` ✅实测 | 直接 `pnpm` ✅单测 |
| 路径 | `savesDir` 内校验 | 同（分隔符按平台） |

macOS / Linux 真机先跑 `node scripts/selfcheck.mjs`，全部 OK 再装。
（Ubuntu 24.04.5 + Node 22.23.5 已实测：19/19 测试通过、selfcheck 全绿。）

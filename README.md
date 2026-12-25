# dsh-encapsulation

给 DeepSeek Harness 加一个「存档管理」面板：管理多套互相隔离的环境，也能把整套环境打成包搬到别的机器。

**一份「存档」= 一个独立实例**：自己的 `DSH_HOME`、工作区、端口、插件清单，互不干扰。

---

## 30 秒判断你该看哪一段

| 你的情况 | 看这里 |
|---|---|
| 别人给了我一个**备份包**（几百 MB 的 `.zip`），我要在自己电脑上跑起来 | [A. 解压就能用](#a-收到备份包解压就能用) |
| 别人给了我一个**存档封包**（几十 MB 的 `.dsavepack.zip`），我要导入 | [B. 导入存档封包](#b-导入存档封包) |
| 我想把**自己配好的环境打包**发给别人 | [C. 打包给别人](#c-打包给别人) |
| 我要**装这个插件** | [D. 安装](#d-安装) |

---

## A. 收到备份包，解压就能用

备份包是几百 MB 的 `.zip`，里面是**整个 DSH 程序 + 你的数据**。目标机器上不需要预先装 DSH。

### 最省事的方式：双击启动器

解压后你会看到：

```
dsh-home/            程序本体
.dsh/                你的数据（插件、对话、凭据）
启动 DSH.cmd         ← 双击这个
backup.json          说明文件，看完可以删
```

**双击 `启动 DSH.cmd`**，它会自动完成剩下的全部：

1. 检查同目录下 `dsh-home/` 和 `.dsh/` 是否完整
2. 如果 `C:\Users\<你>\.dsh` 已有配置 → **先改名备份**（`.dsh.bak-时间戳`），不会直接覆盖
3. 把 `.dsh` 复制到 `C:\Users\<你>\.dsh`（15000+ 文件，用 robocopy，约 25 秒）
4. 如果包里有本地路径插件 → **自动装依赖**（见下一节，几分钟）
5. 启动 `DeepSeek Harness.exe`

**第 4 步会有明显的等待**，会弹一个 PowerShell 窗口滚动输出，别关它。

出错时它会停下来告诉你原因（缺文件、配置被占用、磁盘空间不足、杀软拦截），不会一闪而过。

> **提示**：程序目录本身（`dsh-home`）放在哪都行——你把整个解压目录放 `D:\` 或 `E:\` 都不影响，
> 启动器会以自己所在位置为基准去找 `dsh-home`。只要确保**别放 `C:\Program Files`**（权限麻烦）、
> 路径别太长、尽量别用中文路径。

---

### 第一次启动会装依赖，要等几分钟

**别以为卡死了**。新机器上第一次启动时，启动器会补装插件依赖，这一步是必须的：

**为什么必须装**：包里**故意不包含** `node_modules` 里的依赖实体（那会是 1.5 GB 且不可移植）。
包里只带插件的**源码 / 包清单**，真实依赖由新机器上的 pnpm 从 npm 下载后重建。

**要多久**：实测 38 秒 ~ 5 分钟（取决于网速）。你会看到：

```
[需要恢复本地插件] 即将运行 restore-links.ps1 ...
共 13 个本地插件待恢复，profile = desktop
  [原路径不可用] dsh-tool-pavo: Access to the path 'dsh-top-work' is denied.
           改指向 C:/Users/你/.dsh/linked-plugins/dsh-tool-pavo
  ...
有 13 个插件改了指向，需要重新安装依赖。
正在 pnpm install（可能需要几分钟）...
Progress: resolved 55, reused 46, downloaded 9, added 55, done
  [成功] 依赖已装好（node_modules 顶层 60 项，.pnpm 1 项）。
Done in 38.2s using pnpm v11.28.5
```

看到 **`[成功] 依赖已装好`** 就说明没问题了，然后 DSH 会自动启动。

**如果显示 `[失败]`**：把脚本最后打印的那三行手动命令复制到 PowerShell 里跑一遍即可，
它已经带好 `--no-frozen-lockfile` 参数。

---

### 本地路径插件（`link:` / `file:`）已经自动带在包里

以前这类插件是个坑：源码放在你自己的开发目录（比如 `D:\dsh-top-work\plugins\xxx`），
不在 `~/.dsh` 里，只留一个符号链接，打包时会丢失。

**现在不会了**。打包时会把这类插件的**源码一起复制进包内**：

```
.dsh/linked-plugins/
  dsh-tool-pavo/                    ← 源码，完整复制
  dsh-tool-glm-bridge/
  ...
  manifest.json                     ← 记录了每个插件原来的绝对路径
```

新机器上 `restore-links.ps1` 会读 `manifest.json`，做两级处理：

1. **原路径还能建** → 就把源码复制回原位置，`package.json` 和 lockfile 都不用改
2. **原路径建不出来**（新机器没有 `D:\dsh-top-work`）→ 把 `package.json` 里的
   `link:` 指向改成**包内的绝对路径** `C:/Users/<你>/.dsh/linked-plugins/<插件名>`，
   再跑 `pnpm install` 重建链接

**所以新机器上不需要「回原机补齐」任何插件源码。**

---

---

### 手动方式（启动器不可用时）

<details>
<summary>点开看手动步骤</summary>

#### 1. 把程序挪到一个地方

`dsh-home` 整个文件夹，放到你喜欢的位置：

```
D:\DeepSeek Harness\
```

#### 2. 把数据放到固定位置

`.dsh` 整个文件夹，放到：

```
C:\Users\<你的用户名>\.dsh
```

这个位置是程序写死读的，放别处会当成全新安装。**如果那里已经有 `.dsh`，先备份再替换**。

#### 3. 双击运行

```
D:\DeepSeek Harness\DeepSeek Harness.exe
```

</details>

### 插件依赖是怎么来的（一句话版）

包里有**插件源码和清单**，没有依赖实体。新机器上第一次启动时由启动器补装（几分钟），
之后就是正常的 DSH，再启动不需要等待。

---

## B. 导入存档封包

存档封包是几十 MB 的 `.dsavepack.zip`，里面是**一份隔离环境**，不是整个程序。

> 和备份包的区别：备份包 = 整个 DSH；存档封包 = 某一份存档（要装在已有的 DSH 里）。

### 前提

已经有 DSH，且装了本插件（见 [D. 安装](#d-安装)）。

### 步骤

1. 左侧菜单打开「**存档管理**」
2. 选中任意一份存档（或先点「新建存档」）
3. 切到「**封包**」页签
4. 在「**导入封包**」区域：选择文件，或直接填本机上的完整路径
5. 导入成功后列表里会多出一份存档（撞名会自动加 `-2`）
6. 选中它，点「**启动**」

导入的存档是独立的，不会影响你现有的环境。

---

## C. 打包给别人

### 1. 打开「存档管理」

左侧菜单 →「存档管理」。

### 2. 选中「主 Harness」

列表**最上面**那条，就是你正在用的这个 DSH 本身。

### 3. 点「封包 + 数据」

弹出这个界面：

```
┌─ 打包内容 ────────────────────────────┐
│ 插件（默认全选）      [全选][全不选]   │
│   ☑ dsh-blender-plugin                │
│   ☑ dsh-comfyui                       │
│   … 共 26 个                           │
│                                       │
│ 插件数据（默认全不带）                 │
│   ☐ dsh-comfyui · 0.0 MB              │
│                                       │
│ ☐ 包含 API 凭据（.credentials.yaml，明文）│
│                                       │
│ 导出到                                 │
│ ┌───────────────────────────────────┐ │
│ │ 留空 = 默认 exports 目录            │ │
│ └───────────────────────────────────┘ │
│                      [取消] [开始打包] │
└───────────────────────────────────────┘
```

### 4. 三个要留意的地方

| 项目 | 默认 | 说明 |
|---|---|---|
| **插件** | ✅ **全选** | 对方要装的插件。取消勾选的，**声明和代码都不会进包**，对方那边完全看不到 |
| **插件数据** | ❌ 全不选 | 插件里你填的 API Key 会存在这。**默认一个都不带最安全** |
| **API 凭据** | ❌ 不带 | 见下方说明 |

### 5. 导出到哪

- **留空** → 默认 `<存档目录>/exports`
- **填绝对路径**（如 `F:\DSH备份`）→ 导出到那里，不存在会自动创建

只接受绝对路径，且会拒绝 `C:\Windows`、`C:\Program Files` 这类系统目录。

> **包的正确性由插件自己把关**：打包结束后会自动门检，
> `resources/app.asar`、`app.asar.unpacked/`、`resources/runtime/` 三项骨架
> 缺任何一个都判打包失败，不会交付出"双击启动就崩"的包。
> 如果门检报错，说明排除规则又误伤了程序目录——那一定是个 bug，请提 issue。

**「凭据」这一项排除的不止 `.credentials.yaml`**，还包括这些（默认全不带）：

```
.dsh/*.key                第三方 API Key（如 bizyair.key）
.dsh/*.pem                证书私钥
.dsh/*.token              各类令牌
.dsh/*credentials*        名字带 credentials 的
.dsh/*secret*             名字带 secret 的
.dsh/dsh-console-*.json   控制面令牌与设备登记
```

只有勾选「包含 API 凭据」才会带。**别随便勾**——等于把 API 余额和 DSH 控制权一起交出去。

### 6. 发给对方

打包完会告诉你文件路径。把那个 `.zip` 发过去，让对方按 [A. 解压就能用](#a-收到备份包解压就能用) 操作。

---

## D. 安装

```bash
# 方式 1：从 Release 下载 tgz（推荐）
# 先去 Releases 页面下载 dsh-encapsulation-x.y.z.tgz，然后：
dsh plugin --profile desktop add file:/path/to/dsh-encapsulation-x.y.z.tgz

# 方式 2：本地目录（开发用，改文件即时生效）
dsh plugin --profile desktop add file:/path/to/dsh-encapsulation

# 方式 3：发布到 npm 后
dsh plugin --profile desktop add dsh-encapsulation
```

也可以在 DSH 的「插件 → 添加插件 → 本地目录」里选目录安装。

装完**刷新一次页面**（Ctrl+R），左侧会出现「存档管理」。

---

## 功能说明

### 列表里那条「主 Harness」是什么

列表最上面固定有一条「主 Harness」——就是你正在用的这个 DSH 本身。它不是存档，所以只给三种操作：

| 操作 | 说明 |
|---|---|
| **刷新** | 重新探测版本与安装目录，并强制重新检查更新 |
| **版本更新** | 对比官方更新源：有新版本时可点；**当前已是最新版本时按钮置灰不可点** |
| **封包 / 封包 + 数据** | 导出整套安装（见 [C](#c-打包给别人)） |

启动、停止、改名、删除、安装运行时**一律不提供**——它本来就是正在跑的进程，也没有 `*.dsave.json`。

非 Windows 或非 Electron 打包版（比如从 npm 装的纯 node 版）时**这条不会出现**。

#### 版本更新怎么工作

- **检测**：当前版本读安装目录 `resources/app.asar` 的 `package.json`；最新版本读
  `resources/app-update.yml` 指向的官方 feed（如 `.../feeds/win-x64/nightly.yml`），按 semver 比较。
  检查结果缓存 10 分钟，点「刷新」强制重查。可用 `DSH_ENCAPSULATION_UPDATE_FEED` 覆盖 feed 地址。
- **按钮状态**：有新版本才可点击；已是最新（当前 ≥ 最新）时 `disabled`（半透明灰、不可点）；
  检查失败时可点击重试。
- **点击后**：确认弹窗（当前 → 最新、安装包大小）→ 后台任务：下载官方安装程序到
  `~/.dsh/data/dsh-encapsulation/updates/` → 校验大小与 sha512 → 启动官方安装向导。
  校验不过会删除下载的文件并报错。已下载且校验通过的同版本包会直接复用。
- **后台任务，不占住请求**：`POST /dsh-encapsulation/main-harness/update` 立即返回
  `{ ok:true, started:true, taskId }`，后续检查 / 下载 / 关插件 / 启动安装器都在后台执行；
  进度（`kind:'update'` 的 `updating` → `done` / `error`）写进 `GET /dsh-encapsulation/progress`。
  前端每 500ms 轮询：右下角浮窗显示「正在下载更新 xx%」，完成弹绿色通知（含关闭了多少第三方插件），
  失败弹顶部红色错误条并在进度窗里显示具体原因。下载 300 MB 再久，也不会因为长连接被掐断而
  变成「Failed to fetch + 失败 0%」。
- **防崩：更新前自动关闭所有第三方插件**。在下载、校验通过、启动安装程序之前：
  - `dsh.profile.bundles` 里移除非 `@deepseek-ai/*` 的 bundle（官方内核 bundle 保留）；
  - `cordis.patch.yml` 末尾追加所有第三方条目（含 insert 子项）的 `disabled: true` 覆盖；
  - 原 `package.json` / `cordis.patch.yml` 全文备份到
    `~/.dsh/data/dsh-encapsulation/update-plugin-guard.json`；
  - 新版本首次启动只加载官方内核（dsh-encapsulation 自己也会被关闭）；需要时在 DSH 原生「插件」管理里
    逐个重新启用，或用备份恢复。关闭插件失败不会启动安装程序；安装程序启动失败会自动回滚插件状态。
- **安装**：官方安装向导默认装回它记住的原安装目录（覆盖升级）；用户数据在 `~/.dsh`，不受影响。
  安装时当前 DSH 会退出，装完重新打开 DSH 即完成更新。
- **迁移包版主 Harness**：如果当前主 Harness 是从封包解压出来的（不是官方安装器装的），官方安装器不会
  认这个目录，会装到默认目录 `%LOCALAPPDATA%\Programs\DeepSeek Harness`；装完请从新位置的 DSH 启动。
  插件不会强制传 `/D=`，避免把向导导向一个它拒绝覆盖的目录。

### 它读什么

| 数据 | 来源 |
|---|---|
| 存档列表 / 详情 | `<savesDir>/*.dsave.json`（真实解析，宽容降级） |
| 隔离五条 | 工作区 / 实例根 / 端口 / daemon / 运行时 |
| 插件清单 | `<savesDir>/<id>/plugins.json`（装 / 停 / 删写这里） |
| 市场 | `marketIndexUrl`（默认 awesome-dsh-plugin.com），失败回退本地缓存 |
| 运行时 | 起 `node <entry> --port <auto> --no-open`，`DSH_HOME` 与工作区都在存档内 |
| 日志 | `<savesDir>/<id>/logs/run-*.log` |

默认 `savesDir` 是 `~/.dsh/pcl/saves`，可用 `cordis.patch.yml` 的 `savesDir` 或环境变量 `DSH_PCL_SAVES_DIR` 改。

### 存档封包 vs 主 Harness 备份

两个东西常被搞混，用途完全不同：

| | 存档封包 | 主 Harness 备份 |
|---|---|---|
| 扩展名 | `.dsavepack.zip` | `.zip` |
| 体积 | 几十 MB | 几百 MB |
| 内容 | 一份存档的 node 运行时 + 数据 | 整个 Electron 程序 + 你的数据 |
| 怎么用 | 通过「导入封包」装进已有 DSH | **直接解压**就能跑 |
| 跨平台 | ✅ 目标机自己装运行时 | ❌ Windows 包只能 Windows 跑 |

**把主 Harness 备份丢进「导入封包」会被拒绝**——它没有 `pack.json`，不是存档封包。

### 边界

- 存档本体只在「新建 / 改名 / 删除」三个显式动作里写
- 插件装载只写 `plugins.json`，不碰 `*.dsave.json`
- 所有路径都在 `savesDir` 内，越界请求直接拒绝（导出目录是唯一例外，见上文）
- 启动运行时是真进程（自己的 DSH_HOME / 工作区 / 端口），可停止

---

## 技术细节

### HTTP 面（Host 半）

全部挂在 `/dsh-encapsulation/` 下，只服务本机同源页面：

```
GET  /dsh-encapsulation/status
GET  /dsh-encapsulation/saves
GET  /dsh-encapsulation/save?id=
POST /dsh-encapsulation/save/create | rename | delete
GET  /dsh-encapsulation/plugins?id=
POST /dsh-encapsulation/plugins/toggle | remove | install
GET  /dsh-encapsulation/market?query=&refresh=1
GET  /dsh-encapsulation/harness/status | start | stop
GET  /dsh-encapsulation/log?id=
GET  /dsh-encapsulation/paths?id=
GET  /dsh-encapsulation/pack/list
POST /dsh-encapsulation/pack/export   { id, includeRuntime, includeDeps, includeSessions, includeSecrets, outDir? }
POST /dsh-encapsulation/pack/import   { path } 或 { fileName, dataBase64 }
GET  /dsh-encapsulation/main-harness
POST /dsh-encapsulation/main-harness/export  { includeUserData, plugins?, dataPlugins?, includeSecrets?, outDir? }
       → 立即返回 { ok:true, started:true, taskId }；打包进度/结果走 GET /dsh-encapsulation/progress（kind:'main-pack'）
POST /dsh-encapsulation/main-harness/update  { confirm:true, silent? }
       → 立即返回 { ok:true, started:true, taskId }；下载/校验/关插件/启动安装器的结果走 /progress（kind:'update'）
POST /dsh-encapsulation/main-harness/import  { path }
```

### 要求与边界

- **DSH** ≥ 0.2.1-rc.1（`engines.dsh`）；**Node** ≥ 22
- **pnpm** 在 PATH 里：装运行时、装插件、主 Harness 安装都走它
- 平台：Windows 完整（`tar.exe` / `taskkill` / `rundll32`）；
  **Linux 已实测**（Ubuntu 24.04.5 + Node 22.23.5：测试 115/115、`selfcheck.mjs` 7 项全绿）；
  macOS 走 `open`，darwin 分支由 `platform.test.mjs` 注入覆盖，**未在真机实测**
- Linux 前置：`pnpm` 与 `xdg-open`（`apt install xdg-utils`），`node scripts/selfcheck.mjs` 会逐项告诉你缺什么
- 零运行时依赖：zip 由 `lib/zip.js` 用 `node:zlib` 进程内处理，不需要 `unzip`

### 自检与测试

```bash
node scripts/selfcheck.mjs   # 这台机器能不能用：node / tar / pnpm / 平台命令
npm test                     # 115 项
```

`npm test` 覆盖：封包往返、密钥默认不带、client 契约、三平台命令分支、zip 解压器（store/deflate/路径穿越/非 zip）。

### 平台矩阵

| 能力 | Windows | macOS / Linux |
|---|---|---|
| 启动/停止运行时 | `taskkill /T /F` ✅实测 | `kill -TERM` ✅单测 |
| 打开实例界面 | `rundll32 url.dll,FileProtocolHandler` ✅实测 | `open` / `xdg-open` ✅单测 |
| 封包容器 | `.dsavepack.zip`（bsdtar）✅实测 | Linux 用 `.tar.gz`（GNU tar 不能写 zip）✅实测；导入 `.zip` 走 Node 原生解压 ✅实测 |
| 装运行时/插件 | `cmd /c pnpm` ✅实测 | 直接 `pnpm` ✅单测 |
| 主 Harness 整包 | ✅实测（1.1 GB → 387 MB / 29 s） | ❌ 未适配 |

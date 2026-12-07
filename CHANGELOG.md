# Changelog

本文件记录 dsh-encapsulation 的所有值得注意的变更。
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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

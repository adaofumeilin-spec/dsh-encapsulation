![存档工作台](preview.svg)

## 它是什么

在 DeepSeek Harness 里管**多套互相隔离的环境**：**一份存档 = 一个隔离实例**（自己的
DSH_HOME、自己的工作区、自己的端口、自己的插件清单）。左侧菜单里的「存档管理」
就是这个工作台，点开即用。

## 能做什么

- **存档列表**：读 `saves/` 下所有 `*.dsave.json`，显示名字、运行时、隔离是否就绪、插件数、进程状态。
- **隔离自检五条**：独立工作区 / 独立实例根 / 端口不复用 / 不共享 daemon / 运行时已装，逐条给依据。
- **运行时**：包名版本、入口、DSH_HOME、工作区、端口策略、环境变量计划。
- **插件**：读 `saves/<id>/plugins.json`，装 / 停 / 删；市场索引可搜可装（写进插件清单）。
- **启动**：用存档自己的入口起一个 `dsh --port <自动> --no-open` 进程，`DSH_HOME` 与工作区都在存档内；可停止（Windows 走整棵进程树）。
- **日志**：启动日志落到 `saves/<id>/logs/run-*.log`，页面直接看尾部。
- **新建 / 改名 / 删除**存档。

## 边界

- 存档本体只在「改名 / 删除 / 新建」三个显式动作里写；插件装载只写 `plugins.json`。
- 所有路径都在 `savesDir` 之内，越界请求一律拒绝。
- 市场拉不到时回退本地缓存，并明确标注「缓存」。

## 依赖的真实目录

默认 `~/.dsh/pcl/saves`，可用 `cordis.patch.yml` 的 `savesDir` 或环境变量
`DSH_PCL_SAVES_DIR` 覆盖。

---

## 主 Harness 整包（迁移包）

### 它是什么

存档列表最上面那条 **「主 Harness」** 不是存档，是**正在运行的这一整套 DSH 本身**。
它是虚拟行：`id = '__main__'`、`kind = 'main'`、`readonly = true`，
`capabilities = ['refresh', 'pack']`——**只能刷新和封包，不能启动 / 改名 / 删除**。

前端靠这几个字段决定渲染哪些按钮，`loadSave()` 会直接拒绝 `__main__` 的其它操作。

### 它做什么

把**整个 DSH 程序 + 你的数据 + 插件源码**打成一个包，拿到另一台电脑上解压就能跑。

```
dsh-home/          程序本体（Electron 安装目录整体镜像）
.dsh/              你的数据（过滤后，见下）
.dsh/linked-plugins/   link:/file: 插件的源码 + manifest.json
Start-DSH.cmd      启动器
restore-links.ps1  插件恢复脚本（有本地插件时才会生成）
README-BACKUP.txt  给接收方看的说明
backup.json        打包声明（includeUserData / includeSecrets / plugins / layout）
```

### 打包时的过滤规则

**`dsh-home/` 整体镜像，不做任何挑选**——它是程序本体，少一个文件就可能起不来。

**`.dsh/` 要做过滤**（否则包会膨胀到不可用）：

| 排除项 | 原因 |
|---|---|
| 运行时缓存、日志、`dsh-ops` 缓存层 | 无意义且体积大 |
| `.dsh/profiles/node_modules`（**共享依赖层**） | pnpm 的符号链接集合，指向 `.pnpm` 实体；实测用户机上多半是断链 |
| 各 profile `node_modules` 里的**断链** | 实体已不存在的本地 link 插件，bsdtar 会 `Cannot stat` |
| 未选中插件的**代码**（不只是声明） | 否则会出现「声明里没它、node_modules 里却有它」的矛盾状态 |
| 凭据类文件（默认关） | `.credentials.yaml`、`*.key`、`*.pem`、`*.token`、`*credentials*`、`*secret*`、`dsh-console-*.json` |

### ⚠️ 各 profile 自己的 `node_modules` 必须**保留**

这一条是踩过大坑的：

```
.dsh/profiles/<profile>/node_modules/
  dsh-ops/          138 MB   ← 插件本体
  dsh-ppt/           13 MB   ← 插件本体
  zod/              8.1 MB   ← 传递依赖
  ...
```

**那是插件本体所在**。历史上整层排掉过一次，结果用户解压后**一个插件都没有**，
所有插件显示「包不可用」，只能回原机补齐——这是最严重的一次事故。

现在只排掉里面的**断链**和**未勾选插件**，其余全保留。

**注意**：`node_modules/.pnpm` 里通常只有 `lock.yaml`（pnpm v11 把实体放全局 store），
所以**传递依赖仍然需要新机 `pnpm install` 重建**——插件本体带过来了，依赖没带全。

**`--exclude` 是全局模式匹配**，早期版本用 `--exclude '*/node_modules'`
把程序自己的 `app.asar.unpacked` 和 `runtime` 依赖也一并排除了，导致目标机器
`koffi` ENOENT 崩溃。现在只排除上面表格里那几条精确路径。

### `link:` / `file:` 插件怎么处理

这类插件的**源码不在 `~/.dsh` 里**，而在用户的开发目录，只在 `node_modules` 下留个符号链接。
符号链接在打包时会被跳过（断链还会让 bsdtar 整体失败），所以必须专门处理：

1. 读 profile 的 `dependencies`，找出所有 `link:` / `file:` 条目并解析真实路径
2. 把源码复制到包内 `.dsh/linked-plugins/<插件名>/`（排除 `node_modules` 与 `.git`）
3. 写 `.dsh/linked-plugins/manifest.json`，记录每个插件的原始绝对路径
4. 包根生成 `restore-links.ps1`

新机器上 `restore-links.ps1` 做两级降级：

| 情况 | 处理 |
|---|---|
| 原路径还能建 | 源码复制回原位置，`package.json` 和 lockfile 都不改 |
| 原路径建不出来 | `package.json` 的 `link:` 改成**包内绝对路径**，再 `pnpm install` 重建链接 |

**必须写绝对路径**。实测写相对路径 `link:../../linked-plugins/xxx` 会让 DSH 报
`cannot resolve profile bundle`：它的 `resolveBundleDir` 用
`createRequire(anchor).resolve.paths()` + `existsSync` 判断，
相对符号链接的基准层级和 `resolve.paths()` 给出的对不上，直接返回 false。

### 打包流程里几个必须注意的点

1. **用 robocopy 部署，不用 xcopy**
   实测 xcopy 复制 15000+ 文件会在中途报 `file creation error - The system cannot
   find the path specified` 并整体失败；robocopy 同一份目录一次过
   （`Dirs 4854 / Files 15178 / FAILED 0`，25 秒）。判据是 `errorlevel 8`
   （robocopy 的 0-7 都算成功）。

2. **写 `package.json` 不能带 BOM**
   PowerShell 5.1 的 `Set-Content -Encoding UTF8` 强制写 `EF BB BF`，
   而 DSH 的 `readProfileManifest` 直接 `JSON.parse`，不容忍 BOM，会崩在
   `dsh-desktop:boot`。必须用 `[System.IO.File]::WriteAllText` +
   `UTF8Encoding($false)`。

3. **调 pnpm 必须通过 `node.cmd` + `DSH_DESKTOP_NODE_EXECUTABLE`**
   `runtime/bin/node` 是 `#!/bin/sh` 壳脚本（Linux 用），`node.cmd` 只是包装器，
   它 exec 的是 `%DSH_DESKTOP_NODE_EXECUTABLE%`（Electron 主程序）。
   不设这个变量就调 `node.cmd`，pnpm 根本不会启动，且**静默无输出**。

4. **`pnpm install` 要三个前置**
   - 先删掉包里那半残的 `node_modules`（否则 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`）
   - 设 `CI=true`（让 pnpm 不做交互确认）
   - 带 `--no-frozen-lockfile`（`CI` 会默认开 frozen-lockfile，
     而包里的 lockfile 记的是原机路径，和新机 `package.json` 对不上会中止）

5. **装完必须硬校验**
   `pnpm install` 有时退出码 0、输出空白，实际一个包都没装。
   判据看 **`node_modules` 顶层条目数**（排除 `.bin` / `.pnpm`），
   **不要看 `.pnpm`**——pnpm v11 把真实依赖放全局 store，
   profile 的 `.pnpm` 里常常只有 `lock.yaml` 一项。

6. **启动器部署完要 `start /wait` 等恢复脚本跑完**
   依赖没装好就启动 DSH，插件会全部显示「包不可用」。

### 边界

- 整包导出**只支持 Windows**：macOS 是 `.app` bundle、Linux 是 AppImage / deb，
  安装形态不同，`detectMainHarness` 直接返回未适配。
- 包内**不含依赖实体**，新机第一次启动需要联网装依赖（几分钟）。
- 凭据默认**不打包**，需要时在封包对话框里显式勾选。

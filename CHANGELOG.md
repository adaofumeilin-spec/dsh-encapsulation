# Changelog

本文件记录 dsh-encapsulation 的所有值得注意的变更。
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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

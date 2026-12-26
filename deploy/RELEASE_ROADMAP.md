# 全能文献阅读工具 — 全平台统一架构与持续更新规划

> **核心目标**：一套代码库同时支撑 **macOS · Windows · Android 平板 (vivo Pad 6 Pro 13.3") · iOS (iPhone 17 Pro Max) · 浏览器/PWA** 五端，并且未来迭代新功能时，尽可能做到 **「改一次，全端同步升级」**。

---

## 一、五端形态与架构总览

| 终端 | 运行形态 | 打包方式 | 默认模式 | 更新成本 |
|---|---|---|---|---|
| **Web / PWA** | 浏览器 / 添加到主屏幕 | Vite `dist/` 由阿里云 Caddy 直接托管 | 云端多用户 | **0 成本（服务端一更新，刷新即生效）** |
| **MacBook Air M5** | 原生 `.app`（Electron） | `npm run pack:mac` | 本地离线 / 云端双模切换 | 一键脚本 15 秒重打包 |
| **Windows 10/11** | 绿色便携 `.exe` / `.zip`（Electron） | `npm run pack:win`（可在 Mac 上直接交叉打包） | 云端即开即用（也支持本机 Python） | 一键脚本 15 秒交叉打包 |
| **vivo Pad 6 Pro 13.3"** | 原生 `.apk`（Capacitor Android） | `npm run mobile:apk`（13.3" 3K 高清 + 多窗优化） | 云端多用户 + 系统 WPS/Adobe 打开 | 一键脚本 30 秒出新 APK |
| **iPhone 17 Pro Max** | 原生 iOS App（Capacitor + SPM） | `npm run mobile:ios`（本机 Xcode 真机安装） | 云端多用户 + 系统文件/隔空投送 | Xcode 一键 `⌘R` 覆盖更新 |

---

## 二、未来持续更新的「三层更新策略」

以后你新增功能或修复 Bug 时，不需要每次都手动重装 5 个端，按改动类型分三层处理：

### 第 1 层：后端能力升级（占比 ~60% — **全端零重装，秒级生效**）
只要改动落在 `backend/` 目录（例如：新增大模型供应商、优化 PDFMathTranslate 排版与跳过参考文献规则、升级 CCF 论文评级目录、调整论文 8 维解析提示词、修复云端并发/缓存策略）：
1. 在阿里云服务器执行 `git pull && docker compose up -d --build`；
2. **Mac、Windows、vivo Pad、iPhone、Web 五端立刻全部享受最新能力**，任何客户端都无需重装！

### 第 2 层：前端 UI / 交互升级（占比 ~35% — **一键全端同步**）
当改动落在 `src/` 目录（新增按钮、优化配色、调整文献库交互）：
1. 阿里云服务器重新构建 `dist/` 后，**Web/PWA 立即自动生效**；
2. 本机按需运行对应打包命令即可更新原生客户端：
   - Mac：`npm run pack:mac`
   - Windows：`npm run pack:win`
   - Android 平板：`npm run mobile:apk`
   - iPhone：`npm run mobile:ios`（在 Xcode 点 `⌘R`）
3. **进阶规划（V2.0 推荐）**：后续可在后端 `/api/system/info` 增加 `latestVersion` 与更新日志接口，客户端启动时静默比对版本号，发现新版在顶部弹一条轻量更新提示条（桌面端直链下载最新安装包、Android 直接跳转下载最新 APK）。

### 第 3 层：原生壳 / 底层权限升级（占比 ~5% — **极少变动**）
只有新增系统级原生插件（例如：系统级分享接收、原生离线 SQLite 同步、蓝牙键盘快捷键监听）时，才需要调整 `electron/`、`android/` 或 `ios/` 目录并重新编译原生包。

---

## 三、推荐的版本号与 GitHub 自动发布路线

为了让你以后维护像专业开源软件一样省心，建议采用以下规范：

1. **统一版本号源头**：以根目录 `package.json` 的 `"version"`（如 `1.0.0` → `1.1.0`）作为五端唯一版本号；
2. **分支策略**：
   - `main`：稳定发布分支，阿里云服务器直接拉取 `main` 部署；
   - `dev`（可选）：日常实验新功能，测试通过再合并进 `main`。
3. **进阶自动化（后续随时可加）**：
   - 接入 **GitHub Actions**（`.github/workflows/release.yml`）：当你推送 `v1.1.0` 标签时，GitHub 云端构建机自动同时编出 **macOS `.dmg` + Windows `.exe/.zip` + Android `.apk`** 并自动发布到你的 GitHub Releases 页面，手机和平板点链接就能直接升级，连本机打包命令都省了！

---

## 四、当前已落地的全部一键命令速查

```bash
# 同步前端到 iOS + Android 原生工程
npm run mobile:sync

# 打包 macOS Apple Silicon (.app)
npm run pack:mac

# 在 Mac 上直接交叉打包 Windows 64位绿色版 (.exe + .zip)
npm run pack:win

# 编译 Android 平板安装包 (.apk，已为 vivo Pad 6 Pro 13.3" 3K 调优)
npm run mobile:apk

# 同步并打开 Xcode（真机安装到 iPhone 17 Pro Max）
npm run mobile:ios
```

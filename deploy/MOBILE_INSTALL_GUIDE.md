# 全能文献阅读工具 — 三端安装与使用指南

> 覆盖你的三台主力设备：**MacBook Air M5 13.3"** · **vivo Pad 6 Pro 13.3"** · **iPhone 17 Pro Max**

---

## 一、vivo Pad 6 Pro 13.3"（安卓平板 `.apk` 直接安装）

### 1. 安装步骤
1. 把项目输出的 APK 文件（`release/android/全能文献阅读工具-vivoPad.apk`）通过微信 / 飞书 / 局域网 / USB 传到 **vivo Pad 6 Pro** 上。
2. 在平板上点击 `.apk` 文件，按 OriginOS 提示允许「安装未知应用」后点击安装。
3. 首次打开会进入 **云端登录/注册页**：
   - 在「云端服务器地址」填入你部署好的阿里云域名（例如 `https://paper.你的域名.com`）；
   - 输入与你 Mac 端一致的账号密码登录，所有文献、文件夹、词库与笔记会立刻同步。

### 2. 13.3" 3K 大屏专属优化说明
- **清晰度锁定**：原生端已锁定 `textZoom = 100` 与 `useWideViewPort`，文字严格按物理 3K 分辨率 1:1 渲染，不会被系统缩放拉糊；你可直接在软件内「引擎设置 → 全局界面字号」自由调节 `14 / 16 / 18 / 20px`。
- **横竖屏自适配**：
  - **横屏使用**：自动切换为与 MacBook Air 13.3" 一致的桌面级左侧栏 + 双栏文献管理库，支持 OriginOS 分屏/小窗；
  - **竖屏使用**：保留文献库左右双栏文件夹树 + 底部原生 Tab 栏。
- **调起 WPS / Adobe 阅读器**：在文献管理库点击任意论文的 **「打开译文」** 或 **「打开原文」**，App 会自动把带鉴权的云端 PDF 缓存到本地并弹出系统打开方式面板，一键选 **WPS Office** 或 **Adobe Acrobat** 即可批注阅读。
- **触屏简介速览**：点击每篇文献卡片上的 **「简介」** 按钮，即可弹出可上下滚动的精读简介弹窗，无需鼠标悬停。

---

## 二、iPhone 17 Pro Max（使用你 Mac 上已装好的 Xcode 真机安装）

本项目 iOS 端已采用 **Swift Package Manager (SPM)**（无需安装 CocoaPods），直接用你 Mac 上现有的 Xcode 即可一键安装到真机：

1. 在终端运行（或直接在 Finder 双击打开）：
   ```bash
   open /Users/wangch/Documents/paper-translator-assistant/ios/App/App.xcodeproj
   ```
2. 用 USB-C 数据线连接 **iPhone 17 Pro Max** 到 Mac，并在手机上点「信任此电脑」。
3. 在 Xcode 左侧点击蓝色项目根节点 **App** → 选中 **TARGETS 下的 App** → 切换到 **Signing & Capabilities**：
   - 勾选 **Automatically manage signing**；
   - 在 **Team** 下拉框选择你自己的免费个人 Apple ID（如未登录，点 `Add Account...` 登录即可）；
   - 如果提示 Bundle Identifier 被占用，把 `com.omnipaper.reader` 改成你专属的即可（例如 `com.wch.omnipaper`）。
4. 在 Xcode 顶部设备选择器选中你的 **iPhone 17 Pro Max**，点击左上角 **▶ Run（快捷键 ⌘R）**。
5. 首次在手机桌面点击图标如果提示「未受信任的开发者」：
   - 打开 iPhone **设置 → 通用 → VPN 与设备管理** → 点你的 Apple ID → 点击 **「信任」** 即可正常使用。

> **小提示**：免费个人 Apple ID 签名的 App 有效期为 7 天，到期前插线重新点一次 `⌘R` 即可 5 秒续签（登录状态和本地设置不会丢失）；也可以直接用 iPhone Safari 打开你的阿里云域名，点分享 → **「添加到主屏幕」** 作为免续签 PWA 备用入口！

---

## 三、Windows 10 / 11（绿色便携版 `.exe` + `.zip`，免装 Python）

1. 将项目打包生成的 `release/win-x64/全能文献阅读工具-win-x64.zip` 拷贝到任意 Windows 10/11 64 位电脑并解压；
2. 双击 **`全能文献阅读工具.exe`** 即可直接启动；
3. 首次启动在未检测到 Windows 本机后端时会自动切到 **云端登录/注册页**，填入你的阿里云域名（如 `https://paper.你的域名.com`）与账号密码，即可与 Mac、vivo Pad 6 Pro、iPhone 实时同步！
4. 如需在 Windows 上也支持本机离线翻译，只需把项目 `backend/` 目录放到 `.exe` 同级目录并配置 Python `.venv` 即可自动切换双模。

---

## 四、MacBook Air M5 13.3"（本地单机 + 云端同步双模）

- **本机单机离线模式（默认）**：直接运行 `/Applications/全能文献阅读工具.app`，连接 `http://127.0.0.1:8765`，无需登录，保留全部本机 WPS/Adobe 打开方式与 Finder 定位。
- **切换为全端云同步模式**：打开左侧 **「引擎设置」→ 最顶部「全端云同步与服务器连接」**，填入阿里云域名并点击 **「连接并切换」**，登录同一账号后即可与 vivo Pad 6 Pro、iPhone 17 Pro Max 实时互通。

---

## 四、后续前端改动后的三端同步命令

每次修改前端代码后，只需在项目根目录执行：

```bash
# 1. 同步更新 Android & iOS 原生工程资源
npm run mobile:sync

# 2. 重新编译安卓 APK（输出到 release/android/）
npm run mobile:apk

# 3. 打开 Xcode 更新 iPhone 版
npm run mobile:ios

# 4. 重新打包 Mac 桌面版
npm run pack:mac
```

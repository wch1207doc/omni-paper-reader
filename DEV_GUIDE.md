# 全能文献阅读工具（Omni Paper Reader）· 全栈开发与代码学习指南

> 本文档面向希望系统学习 **Electron + React + TypeScript + Capacitor (Android/iOS) + FastAPI + SQLAlchemy + PDFMathTranslate + 云服务器部署与热更新** 完整工程实践的开发者。项目所有核心源码均配有详细中文教学注释，推荐按本文档的「阅读路线」逐层精读。

---

## 1. 全端云同步 + 站长控制台架构总览（v0.24）

本项目采用 **「一套 React 前端代码 + 五端统一运行 + 单台云端后端 + 独立站长控制台」** 的现代化全栈架构：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                           五端统一客户端（一套 React 源码）                    │
│                                                                            │
│  💻 macOS (.app)         🪟 Windows (.exe)         📱 Android (vivo Pad)   │
│  Electron 33 壳          Electron 33 壳            Capacitor 9 原生壳      │
│  - 210KB 极速热更新      - 210KB 极速热更新        - 210KB 免安装热更新    │
│  - 本地 PDF 缓存秒开     - 本地 PDF 缓存秒开       - 本机 Data 缓存秒开    │
│  - 右键刷新 / 本地阅读器 - 右键刷新 / 本地阅读器   - 仿 QQ 阻尼下拉刷新    │
│                                                                            │
│  📲 iPhone (iOS / PWA)   🌐 Web 浏览器 (HTTPS)                             │
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ HTTPS (HTTP/1.1 & HTTP/2) + JWT Bearer + 设备心跳
                                ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                   自建云服务器（Caddy 自动 HTTPS + FastAPI）                 │
│                                                                            │
│  Caddy 反向代理（自动 Let's Encrypt 证书，禁用 UDP QUIC 防防火墙卡顿）       │
│    ├── 静态托管前端 dist/（Web / PWA 访问入口）                              │
│    └── 反向代理 /api/* ──► FastAPI (127.0.0.1:8765, systemd 常驻)           │
│                              ├── auth.py         JWT + Fernet 加密 + 多设备会话 │
│                              ├── translator.py   公平并发队列 + 隔离 pdf2zh │
│                              ├── paper_analyzer.py CCF 2026 硬匹配 + 8维精读│
│                              ├── glossary_engine.py 词边界匹配 + 摘要抽词   │
│                              ├── admin_routes.py 站长接口 (X-Admin-Token)   │
│                              └── database.py     SQLite WAL / MySQL (9张表) │
│                                                                            │
│  本地常驻资产：doclayout_yolo ONNX 模型（离线秒启）+ 681条 CCF 2026 目录    │
└───────────────────────────────▲────────────────────────────────────────────┘
                                │ X-Admin-Token (仅存站长 Mac 本地 chmod 600)
┌───────────────────────────────┴────────────────────────────────────────────┐
│              Mac 专属「全能文献服务器控制台」(.app 独立应用)                  │
│  admin-console/main.cjs + index.html                                       │
│  - 实时在线用户与多端设备监控（支持远程踢下线）                              │
│  - 账号 CRUD / 数据库全表 CRUD / 用户与系统错误日志                          │
│  - 客户端版本发布、PDF 并发数热调节（1~8路）                                 │
│  - 本机直连阿里云 BssOpenApi（只读 RAM Key）实时查询余额与按月/按日账单      │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. 本地开发目录地图与核心文件说明

项目根目录位于你 Mac 的 **`/Users/wangch/Documents/paper-translator-assistant`**（对应 GitHub 仓库 `omni-paper-reader`）：

```text
paper-translator-assistant/
├── README.md                         # 项目主页介绍、功能清单与快速上手
├── DEV_GUIDE.md                      # 本全栈开发与代码学习指南
├── package.json                      # 前端依赖、Electron/Windows/Android/控制台打包脚本
├── capacitor.config.ts               # Capacitor 移动端（Android / iOS）配置文件
├── tailwind.config.js                # 动态 RGB CSS 变量主题色映射（驱动 8 套 Chrome 配色）
├── docker-compose.yml                # 可选 Docker 一键容器化部署编排
│
├── electron/                         # 【桌面端原生壳层：Mac + Windows】
│   ├── main.ts                       # 主进程：窗口管理、右键刷新菜单、本地 PDF 缓存直开、纯 Node 210KB 热更新引擎
│   └── preload.ts                    # 安全桥接脚本：通过 contextBridge 暴露白名单 API (window.scholarflow)
│
├── android/                          # 【安卓原生壳层：vivo Pad 6 Pro / 手机】
│   └── app/src/main/java/com/omnipaper/reader/
│       └── MainActivity.java         # 3K 屏 1:1 渲染锁、210KB 免安装热更新 (setServerBasePath) + APK 下载安装器
│
├── ios/                              # 【iOS 原生壳层：iPhone / iPad Xcode 工程】
│
├── admin-console/                    # 【独立 Mac 站长服务器控制台】
│   ├── main.cjs                      # 主进程：本机 600 权限配置读写 + 阿里云 BssOpenApi HMAC-SHA1 账单直连
│   ├── preload.cjs                   # 控制台安全桥接
│   └── index.html                    # 控制台完整单页 UI（仪表盘 / 阿里云账单 / 账号 / 全表 / 日志 / 发布）
│
├── src/                              # 【五端共享 React + TypeScript 前端源码】
│   ├── main.tsx                      # React 挂载入口
│   ├── version.ts                    # 全端统一版本号与语义化比较工具
│   ├── types.ts                      # 全局 TypeScript 接口定义
│   ├── index.css                     # 8 套 Chrome 配色变量、安全区适配与样式
│   ├── App.tsx                       # 根状态中枢：登录鉴权、30秒心跳、版本静默检测、同步刷新、二次确认
│   ├── api/client.ts                 # 统一 REST/SSE 客户端：JWT 鉴权、设备指纹头、仿 QQ 账号密码记忆
│   ├── utils/nativeBridge.ts         # Capacitor 原生桥接：本机 PDF 缓存秒开、系统分享面板、状态栏与返回键
│   └── components/
│       ├── AuthView.tsx              # 登录/注册页：固定云端地址 + 仿 QQ 记住账号密码与快捷头像直登
│       ├── LibraryView.tsx           # 文献管理库（默认首页）：文件夹归档、悬停简介、本地缓存直达、外部阅读器
│       ├── WorkspaceView.tsx         # PDF 翻译工作台：拖放导入、双语/译文/解析三态切换、导出
│       ├── TextTranslateView.tsx     # 文本快译：SSE 流式输出、智能区分英文文章与 CLI 代码、本地缓存
│       ├── PaperAnalysisPanel.tsx    # 论文 8 维度精读 + CCF 2026 权威评级档案卡
│       ├── GlossaryView.tsx          # 三层术语词库：搜索、领域筛选、CSV/Excel/JSON 批量导入
│       ├── TasksView.tsx             # 统一翻译历史：PDF + 文本快译历史、展示实际调用模型与精确花费
│       ├── CostsView.tsx             # 费用统计与每日三色堆叠柱图 + 导出 CSV 账单
│       ├── AccountView.tsx           # 独立账号与安全页：多端已登录设备展示、远程踢下线、改密与注销
│       ├── SettingsView.tsx          # 多引擎切换（自动保存）、Chrome 配色、字号、本机/云端存储管理
│       ├── MoreView.tsx              # 手机/平板竖屏独立「更多」整页中心
│       ├── PullToRefresh.tsx         # 仿 QQ 阻尼整页下拉转圈刷新组件
│       ├── UpdateModal.tsx           # 全端统一更新弹窗（桌面/安卓 210KB 极速热更 + 完整包下载）
│       ├── Sidebar.tsx               # 桌面与平板横屏毛玻璃侧边栏
│       └── MobileNav.tsx             # 手机/竖屏底部导航栏
│
├── backend/                          # 【Python FastAPI 云端/本地统一后端】
│   ├── main.py                       # FastAPI 路由总入口（认证/设备/文献/上传/流式快译/直链下载）
│   ├── auth.py                       # JWT 签发、bcrypt 密码哈希、Fernet API Key 加密、并发去重多设备会话、限流
│   ├── database.py                   # SQLAlchemy 2.0 ORM（9 张表 + SQLite WAL + 自动平滑迁移 + 中文目录归档）
│   ├── translator.py                 # 公平多用户并发翻译调度器 + 任务级隔离 pdf2zh 多模型流水线
│   ├── paper_analyzer.py             # CCF 2026 本地 681 条硬匹配 + DBLP 回查 + 8 维度精读 + 多模型计费
│   ├── glossary_engine.py            # 词边界术语匹配、Prompt 注入、摘要自动抽词
│   ├── admin_routes.py               # 站长管理 API（X-Admin-Token 鉴权：在线监控/CRUD/日志/热配/安装包）
│   └── data/ccf_2026.json            # 2026 CCF 官方目录结构化数据（681 条）
│
├── glossaries/                       # 预置 CS / 编程 CLI / 金融 / 密码学可导入 CSV 词库
└── scripts/                          # 【全平台编译、打包与一键部署自动化脚本】
    ├── deploy-aliyun.sh              # 一键同步前后端并自动生成 210KB 热更新包到云服务器（~6秒）
    ├── publish-release.sh            # 一键编译并上传 Mac / Windows / Android 完整安装包
    ├── pack-mac.mjs                  # macOS Apple Silicon (.app) 打包与 ad-hoc 签名
    ├── pack-win.mjs                  # 在 Mac 上无 Wine 交叉打包 Windows 64位（resedit 写图标 + UTF-8 ZIP）
    ├── pack-admin-mac.mjs            # 独立打包 Mac 站长服务器控制台 (.app)
    └── build-android-apk.mjs         # 一键编译并签名 Android Release APK（含国内镜像加速）
```

> **隐私文件保存在哪里？（绝不进入 Git / GitHub）**
> - `~/.omni-paper-admin.json`（权限 `600`）：保存你的控制台管理员密钥与阿里云只读账单 AccessKey；
> - `~/.omni-paper-deploy.env`（权限 `600`）：保存你的云服务器 SSH 连接地址；
> - 云端 `/opt/omni-paper-reader/.env` 与 `backend/data/scholarflow.db`：仅存你的云服务器。

---

## 3. 数据库 9 张核心表设计（SQLAlchemy）

| 表名 | 核心职责 |
| :--- | :--- |
| `users` | 多用户账号表（用户名、必填邮箱、bcrypt 加盐哈希密码、角色） |
| `user_sessions` | 多端设备会话表（按 `user_id + device_id` 严格去重，追踪每台设备的在线心跳与登出状态） |
| `system_logs` | 用户操作与系统错误持久化日志表（翻译失败堆栈、API 报错、登录审计，控制台随时排查） |
| `paper_folders` | 按用户隔离的文献自定义彩色文件夹 |
| `translation_tasks` | PDF 文献档案、归属文件夹、星标、永久保留锁、备注、CCF 评级、8 维度解析、调用模型与花费 |
| `glossary_terms` | 按用户隔离的三层术语词库（全局基础词 / 领域词 / 摘要自动抽取词） |
| `text_translation_cache` | 按「用户 + 模型 + 文本」隔离的 SHA-256 快译缓存（含调用模型与精确花费） |
| `text_translation_logs` | 文本快译计费账单流水（与缓存表解耦，清理缓存不丢历史账单） |
| `app_settings` | 每位用户的多厂商加密 API Key（Fernet `enc:` 前缀）、主题配色、字号与缓存偏好 |

---

## 4. 推荐代码学习路线（从零到全栈的 6 个阶段）

如果你想把这套代码真正学懂、将来自己魔改功能，建议按下面顺序阅读：

1. **阶段 1：看懂前端界面与状态流**
   - 先读 `src/types.ts`（了解全部数据结构）→ `src/api/client.ts`（了解前后端如何通信、鉴权与报错）→ `src/App.tsx`（了解全局状态如何下发给各个页面）。
   - 接着挑一个你最熟悉的页面细读，比如 `src/components/GlossaryView.tsx`（最标准的 CRUD 页面）或 `src/components/AuthView.tsx`（仿 QQ 登录记忆表单）。
2. **阶段 2：看懂 FastAPI 后端与数据库 ORM**
   - 先读 `backend/database.py`（SQLAlchemy 建表、SQLite WAL 高并发配置、平滑加列迁移）→ `backend/auth.py`（JWT 令牌、Fernet 加密、滑动窗口限流、多设备会话）。
   - 再读 `backend/main.py`，对照前端 `src/api/client.ts` 逐个看每个接口是如何收参数、查库、返回 JSON 的。
3. **阶段 3：看懂 AI 核心业务流水线**
   - `backend/translator.py`：公平多用户并发队列、`pdf2zh` 隔离配置多模型调用、跳过参考文献 + 回填混合页、`--skip-subset-fonts` 防图表乱码。
   - `backend/paper_analyzer.py`：PyMuPDF 正文抽取 + DBLP 查出处 + 本地 CCF 2026 硬匹配。
   - `backend/main.py` 中的 `_is_code_or_cli_doc` 与 `/api/translate/text/stream`：SSE 流式输出与智能区分英文文章/命令行文档。
4. **阶段 4：看懂桌面端（Electron）原生桥接与热更新**
   - `electron/preload.ts` + `electron/main.ts`：理解为什么渲染进程不能直接操作磁盘（安全隔离）、如何通过 IPC 实现本地 PDF 缓存秒开、右键刷新菜单，以及纯 Node.js `zlib` 解压实现 210 KB 热更新。
5. **阶段 5：看懂移动端（Capacitor Android/iOS）与跨平台打包**
   - `src/utils/nativeBridge.ts` + `android/app/src/main/java/com/omnipaper/reader/MainActivity.java`：看懂原生 Java 与网页 JS 是如何通过 `@JavascriptInterface` 双向通信，以及如何用 `bridge.setServerBasePath` 实现免安装热更新。
   - `scripts/pack-win.mjs`：看懂如何在 macOS 上零 Wine 交叉生成带图标、带 UTF-8 `0x0800` 防乱码标记的 Windows 便携包。
6. **阶段 6：看懂云端运维与独立站长控制台**
   - `backend/admin_routes.py` + `admin-console/main.cjs` + `admin-console/index.html`：学习如何用独立密钥保护管理后台、动态表 CRUD 白名单防 SQL 注入，以及如何手写阿里云 POP RPC HMAC-SHA1 签名调用官方费用中心 OpenAPI。

---

## 5. 我们一起踩过并彻底解决的 10 个经典实战坑（宝贵经验）

| # | 实战遇到的坑 | 根因 | 最终工程解法 |
| :--- | :--- | :--- | :--- |
| 1 | 云端注册/登录在浏览器里无限卡死 | Caddy 默认广播 HTTP/3 (`alt-svc: h3`)，阿里云安全组未开 UDP 443 | `/etc/caddy/Caddyfile` 显式限制 `protocols h1 h2` + 前端 20s `AbortController` 超时 |
| 2 | `pdf2zh` 翻译后论文矢量图文字变乱码 | 默认字体子集化破坏了 matplotlib/LaTeX 矢量字形索引 | 向 `pdf2zh` 传入 `--skip-subset-fonts` |
| 3 | 切换通义千问后感觉仍在用 DeepSeek | `pdf2zh` 共用全局 `config.json` 与缓存 + 前端切引擎未自动保存 + 界面残留硬编码文案 | 为每个任务生成独立 `--config` + `-s openai:<model>` + `--ignore-cache` + 缓存按模型隔离 + 切引擎自动保存 |
| 4 | Windows 便携包解压后中文文件名全乱码 | macOS `ditto` 生成的 ZIP 未写 UTF-8 标志位 `0x0800`，Windows 按 GBK 解码 | 改用 Python `zipfile` 显式写 `flag_bits |= 0x800`，文本说明写 UTF-8 BOM |
| 5 | Windows 打开云端 PDF 跳浏览器且卡死 | 云端模式走了 `window.open`，Edge 实时拉十几 MB 嵌字 PDF 且缺少 `HEAD` 支持 | 桌面端改为本地缓存优先下载落盘 + 直接调用 WPS/Adobe/默认阅读器秒开 |
| 6 | 文本快译把普通英文文章变成「一词一行」 | 早期代码检测正则把含冒号/双空格的英文误判为 CLI 文档并强迫逐行对齐 | 重写 `_is_code_or_cli_doc` 强特征分类器 + 单字碎行自动合并算法 |
| 7 | 退出登录后控制台仍显示在线 5 分钟 | 旧版无 `/api/auth/logout`，仅靠 5 分钟被动过期 | 新增 `user_sessions` 表 + 30s 心跳 / 90s 超时 + 主动登出 0 秒立刻离线 |
| 8 | 设备列表冒出 10 几台重复/幽灵设备 | 并发启动请求竞态插库 + PDF `?token=` 请求创建了 `auto-*` 行 + Android 14 UA 缩减为 `K` | 全局创建锁按 `(user_id, device_id)` 唯一去重 + 禁止资源链接建会话 + 过滤 `K` 占位符 |
| 9 | 10M 小带宽下每次更新都要拖 110MB 整包且安卓弹未备案 | Electron 内核占 100MB、Android 覆盖装 APK 触发 OriginOS 未备案校验 | 实现桌面（纯 Node）与安卓（`setServerBasePath`）210KB 秒级免安装热更新 |
| 10 | 2核2G 云服务器多用户并发翻译容易 OOM | 每个 `pdf2zh` 进程跑 ONNX 模型占 ~550MB 内存与 1 核 CPU | 服务器配 4G Swap + 本地常驻 ONNX 离线加速 + 按用户公平轮询 2 路并发队列（控制台 1~8 路热调） |

---

## 6. 常用本地开发、打包与发布命令速查

```bash
# 进入项目目录
cd /Users/wangch/Documents/paper-translator-assistant

# 1. 本地开发调试（前端热更新 + 自动打开 Electron 桌面窗口）
npm run dev

# 2. 仅检查 TypeScript 类型与构建前后端产物
npx tsc --noEmit && npm run build

# 3. 常规更新发布（~6 秒！同步云端 + 自动生成 210KB 桌面/安卓热更新包）
bash scripts/deploy-aliyun.sh

# 4. 仅在改动了 Electron/Android 原生底层代码时，才需要重编完整安装包：
npm run pack:mac          # 编译 macOS .app
npm run pack:win          # 在 Mac 上直接编译 Windows x64 便携版 .zip（UTF-8 不乱码）
npm run mobile:apk        # 编译 Android Release APK（vivo Pad 6 Pro）
npm run pack:admin        # 重新打包 Mac 站长服务器控制台 .app
bash scripts/publish-release.sh   # 一键打包并上传全端安装包到阿里云

# 5. 同步代码到 GitHub（如遇 HTTP/2 波动加 -c http.version=HTTP/1.1）
git add -A && git commit -m "描述你的改动" && git -c http.version=HTTP/1.1 push origin main
```

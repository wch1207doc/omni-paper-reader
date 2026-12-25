# 全能文献阅读工具 · 开发与代码学习指南（DEV_GUIDE）

> 本文档面向希望了解 **Electron + React + TypeScript + FastAPI + SQLAlchemy + PDFMathTranslate** 全栈桌面端实现，以及后续进行二次开发的读者。项目核心源码均配有详细中文注释，推荐按本文档顺序阅读。

---

## 1. 整体架构一览

本项目采用 **Electron 原生桌面壳 + Python FastAPI 本地 Sidecar 服务** 架构：

```text
┌──────────────────────────────────────────────────────────────────────────┐
│                  macOS 桌面应用 (全能文献阅读工具.app)                      │
│                                                                          │
│  ┌──────────────────────────┐          IPC (contextBridge)               │
│  │  Electron 主进程          │ ◄──────────────────────────────►          │
│  │  electron/main.ts        │  原生文件框 / 外部打开(WPS/Adobe) / 拖拽    │
│  │  - 原生毛玻璃窗口          │  Finder 定位 / 另存为 / 系统深浅色同步     │
│  │  - 自动拉起/关闭 Python   │                                           │
│  └────────────┬─────────────┘                                            │
│               │ spawn (Sidecar)                                          │
│               ▼                                                          │
│  ┌──────────────────────────┐        HTTP REST & SSE (127.0.0.1:8765)    │
│  │  Python FastAPI 后端      │ ◄──────────────────────────────►          │
│  │  backend/main.py         │  文献库 / 翻译 / 快译 / 词库 / 缓存 / 账单  │
│  │  - database.py (ORM)     │                                            │
│  │  - glossary_engine.py    │   ┌───────────────────────────────────┐    │
│  │  - translator.py (pdf2zh)│   │  React + Tailwind 界面层           │    │
│  │  - paper_analyzer.py     │   │  src/App.tsx                      │    │
│  └────────────┬─────────────┘   │  - LibraryView (文献管理库·首页)   │    │
│               │                 │  - WorkspaceView (PDF 翻译工作台)  │    │
│               ▼                 │  - TextTranslateView (文本快译)    │    │
│     SQLite / MySQL (6张表)       │  - GlossaryView (三层本地词库)     │    │
│     + CCF 2026 本地评级库        │  - TasksView (统一翻译历史)        │    │
│     + 多模型 OpenAI 兼容 API     │  - CostsView (费用与模型统计)      │    │
│                                 │  - SettingsView (引擎/配色/存储)   │    │
│                                 └───────────────────────────────────┘    │
└──────────────────────────────────────────────────────────────────────────┘
```

---

## 2. 项目目录与核心文件说明

```text
omni-paper-reader/
├── README.md                     # 项目主页介绍与快速开始
├── DEV_GUIDE.md                  # 本开发与代码学习指南
├── package.json                  # 前端依赖、Electron 脚本与 macOS 打包命令
├── tailwind.config.js            # 动态 RGB CSS 变量主题色映射（驱动 Chrome 配色）
├── build/
│   ├── icon.icns                 # macOS 多分辨率原生应用图标
│   └── icon.png                  # 1024x1024 图标源图
├── public/
│   └── app-icon.png              # 侧边栏品牌图标
├── electron/
│   ├── main.ts                   # Electron 主进程：毛玻璃窗口、IPC、外部应用扫描与打开、Sidecar 管理
│   └── preload.ts                # 安全桥接脚本：通过 contextBridge 暴露 window.scholarflow
├── src/
│   ├── main.tsx                  # React 挂载入口
│   ├── App.tsx                   # 根组件：全局状态中枢、删除二次确认弹窗、字号与 Chrome 配色同步
│   ├── types.ts                  # 全项目共享的 TypeScript 类型定义
│   ├── index.css                 # 8 套 Chrome 风格 CSS 主题变量 + 窗口拖拽区与滚动条样式
│   ├── api/
│   │   └── client.ts             # 前端请求后端 http://127.0.0.1:8765 的统一 REST & SSE 封装层
│   ├── data/
│   │   └── mockData.ts           # 默认多模型服务商预设与初始种子数据
│   └── components/
│       ├── Sidebar.tsx           # 左侧毛玻璃导航栏（7 个主页面 + 当前模型状态 + 深浅色切换）
│       ├── LibraryView.tsx       # 文献管理库：彩色文件夹、拖拽/下拉移动、原地改名备注、可滚动悬停简介、外部打开方式
│       ├── WorkspaceView.tsx     # 文献翻译工作台：空白拖放导入、双语/译文/解析三态切换与导出
│       ├── TextTranslateView.tsx # 文本快译：SSE 流式输出、编程文档命令保护、逐行对照、本地缓存免重译
│       ├── PaperAnalysisPanel.tsx# 论文精读解析视图：CCF 2026 等级档案卡 + 8 维度精读 + 导出 .md
│       ├── GlossaryView.tsx      # 本地词库：搜索、动态领域筛选、CSV/Excel 批量导入、模板下载
│       ├── TasksView.tsx         # 统一翻译历史：PDF 文献 + 文本快译一体化历史、行内重命名、0花费秒开
│       ├── CostsView.tsx         # 费用统计与账单：每日三色堆叠柱图、调用模型记录、文献与快译 CSV 导出
│       └── SettingsView.tsx      # 多模型 API 切换、Chrome 配色、全局字号、统一存储管理与缓存清理
├── backend/
│   ├── requirements.txt          # Python 依赖清单（含上游兼容版本锁定）
│   ├── main.py                   # FastAPI 路由入口（文件夹/任务/快译流/缓存/词库/设置/账单）
│   ├── database.py               # SQLAlchemy 2.0 ORM（6 张核心表 + 平滑自动迁移 + 中文目录重命名）
│   ├── glossary_engine.py        # 词边界术语匹配、Prompt 注入、摘要自动抽词
│   ├── paper_analyzer.py         # 论文 8 维度结构化解析 + CCF 2026 本地硬匹配 + DBLP 标题回查 + 多模型计费
│   ├── translator.py             # pdf2zh 多模型翻译流水线：防图表乱码 + 跳过参考文献 + 中文目录归档
│   ├── scripts/
│   │   └── parse_ccf_pdf.py      # 将《2026 CCF 官方目录》PDF 解析成 data/ccf_2026.json 的脚本
│   └── data/
│       └── ccf_2026.json         # 解析自 2026 官方目录的 681 条权威期刊/会议评级库
├── glossaries/                   # 预置的 CS / 编程与 CLI / 金融科技 / 密码学可导入 CSV 词库
└── scripts/
    └── pack-mac.mjs              # 轻量级 macOS Apple Silicon (.app) 打包与本地签名脚本
```

---

## 3. 数据库表结构一览（SQLAlchemy）

后端默认使用本地 SQLite（`backend/data/scholarflow.db`），在「设置 → 存储管理」中可切换 MySQL，共包含 6 张表：

| 表名 | 用途 |
| :--- | :--- |
| `paper_folders` | 文献管理库的自定义彩色文件夹 |
| `translation_tasks` | PDF 文献档案、归属文件夹、星标、永久保留锁、个人备注、CCF 评级、8 维度解析、调用模型与费用 |
| `glossary_terms` | 本地三层术语表（全局基础词 / 领域词 / 论文摘要自动抽取词） |
| `text_translation_cache` | 文本快译本地 SHA-256 缓存与历史记录（支持重命名与按期自动清理） |
| `text_translation_logs` | 文本快译计费流水（与缓存表解耦，清理缓存不影响历史费用统计） |
| `app_settings` | 多模型服务商配置、Chrome 配色、全局字号、缓存保留周期等系统设置 |

---

## 4. 代码里最值得学习的 10 个工程技巧

### 技巧 1：Electron 安全通信与原生外部应用打开（`contextIsolation` + `preload.ts`）
- 在 [electron/main.ts](./electron/main.ts) 通过 `ipcMain.handle(...)` 封装原生文件框、另存为对话框、Finder 定位，以及动态扫描本机 PDF 阅读器（`shell:listPdfApps`）并通过 macOS `open -a` 定向打开 WPS / Adobe Acrobat / 预览；在 [electron/preload.ts](./electron/preload.ts) 仅暴露白名单方法。

### 技巧 2：CSS RGB 变量驱动的 Chrome 风格动态换肤与全局字号缩放
- 见 [tailwind.config.js](./tailwind.config.js) 与 [src/index.css](./src/index.css)：将 Tailwind `blue-*` 色阶映射到 `rgb(var(--theme-600) / <alpha-value>)`，并在 `:root[data-color-theme="..."]` 定义 8 套浅/深色双态配色。切换 `<html>` 的 `data-color-theme` 属性即可无闪烁重绘整套界面。
- 全局字号调节利用 Tailwind 基于 `rem` 的特性，在 [src/App.tsx](./src/App.tsx) 动态设置 `document.documentElement.style.fontSize`。

### 技巧 3：多模型 OpenAI 兼容协议接入 `pdf2zh`
- 见 [backend/translator.py](./backend/translator.py) 与 [backend/database.py](./backend/database.py)：各服务商（DeepSeek / 通义千问 / 豆包 / 智谱 / Kimi / OpenAI / 自定义）独立持久化在 `providerProfiles` 中；调用 `pdf2zh` 时自动根据服务商切换 `-s deepseek` 或通用 `-s openai`（传入 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`）。

### 技巧 4：PDF 在 `<iframe>` 内联预览防白屏
- 见 [backend/main.py](./backend/main.py) 的 `get_translated_pdf()`：不传 `FileResponse` 的 `filename` 参数，并显式设置 `headers={"Content-Disposition": "inline"}`，避免 Chromium 触发下载造成白屏。

### 技巧 5：解决 `pdf2zh` 论文矢量图表内文字乱码
- 见 [backend/translator.py](./backend/translator.py)：向 `pdf2zh` 传入 `--skip-subset-fonts`，避免字体子集化破坏 matplotlib / LaTeX 矢量图的内嵌字形索引。

### 技巧 6：精准跳过参考文献（References）且不误伤附录（Appendix）
- 见 [backend/translator.py](./backend/translator.py) 的 `_detect_reference_regions()` 与 `_restore_partial_reference_regions()`：合并同一 `y` 坐标的文本片段识别 `References` 与后续 `Appendix`；纯参考文献页通过 `-p` 排除，混合页用 PyMuPDF `show_pdf_page(..., clip=ref_rect)` 精准贴回原文引用。

### 技巧 7：CCF 2026 本地权威硬匹配（零幻觉）
- 见 [backend/paper_analyzer.py](./backend/paper_analyzer.py)：从 PDF 首页/页眉提取出处（预印本自动经 DBLP 免费 API 回查正式发表出处），再与本地 681 条 [backend/data/ccf_2026.json](./backend/data/ccf_2026.json) 做多级硬匹配。

### 技巧 8：Electron 33 拖拽文件与卡片拖拽共存
- 在 [electron/preload.ts](./electron/preload.ts) 通过 `webUtils.getPathForFile(file)` 获取拖入 PDF 的磁盘路径，并在 [electron/main.ts](./electron/main.ts) 拦截 `will-navigate` 与 macOS `open-file`；在 [src/components/LibraryView.tsx](./src/components/LibraryView.tsx) 中使用 React Ref + `text/plain` 处理文献卡片拖入文件夹，避免与全局文件拖放遮罩冲突。

### 技巧 9：SSE 流式输出 + `AbortController` 防竞态 + 编程文档命令保护 + SHA-256 本地缓存
- 见 [backend/main.py](./backend/main.py) 的 `/api/translate/text/stream`、`_extract_protected_code_tokens()` 与 [src/components/TextTranslateView.tsx](./src/components/TextTranslateView.tsx)：后端提取反引号代码、`--flag`/`-x`、`$ENV`、代码标识符及 40+ 常见 CLI 命令注入保护白名单并强制逐行对齐；同时基于 SHA-256 指纹读写本地缓存表，命中即 0 花费秒开。

### 技巧 10：可移入滚动的悬停简介浮窗（180ms 过渡桥接）
- 见 [src/components/LibraryView.tsx](./src/components/LibraryView.tsx)：鼠标离开卡片时设置 180ms 延迟关闭定时器，进入浮窗时立刻取消定时器，实现流畅的「移上去看长简介 + 滚轮滑动 + 移开自动消失」体验。

---

## 5. 常见二次开发与打包命令

```bash
# 1. 开发模式（前端热更新 + 自动启动桌面窗口）
npm run dev

# 2. 编译前端与 Electron 主进程
npm run build

# 3. 打包生成 macOS 独立应用 release/mac-arm64/全能文献阅读工具.app
npm run pack:mac

# 4. 更新未来年份 CCF 官方目录
./backend/.venv/bin/python backend/scripts/parse_ccf_pdf.py /path/to/new_ccf_catalog.pdf
```

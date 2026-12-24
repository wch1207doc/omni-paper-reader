# 文献翻译助手 · 开发与代码学习指南（DEV_GUIDE）

> 本文档面向想学习 **Electron + React + TypeScript + FastAPI + SQLAlchemy + PDFMathTranslate** 全栈桌面端开发、以及后续自己改造功能的开发者编写。所有源码文件均带有详细中文注释，推荐按本文档顺序阅读。

---

## 1. 整体架构一览

本项目采用桌面端最经典、扩展性最强的 **Electron 原生前端壳 + Python 本地服务（Sidecar）** 架构：

```text
┌──────────────────────────────────────────────────────────────────────┐
│                  macOS 桌面应用 (文献翻译助手.app)                      │
│                                                                      │
│  ┌──────────────────────────┐        IPC (contextBridge)             │
│  │  Electron 主进程          │ ◄──────────────────────────►          │
│  │  electron/main.ts        │  原生文件框 / 另存为 / 拖拽 / 深色模式   │
│  │  - 原生毛玻璃窗口          │                                       │
│  │  - 自动拉起/关闭 Python   │                                       │
│  └────────────┬─────────────┘                                        │
│               │ spawn (Sidecar)                                      │
│               ▼                                                      │
│  ┌──────────────────────────┐      HTTP REST (127.0.0.1:8765)        │
│  │  Python FastAPI 后端      │ ◄──────────────────────────►          │
│  │  backend/main.py         │  词库 / 批量导入 / 翻译 / 解析 / 账单   │
│  │  - database.py (ORM)     │                                        │
│  │  - glossary_engine.py    │   ┌───────────────────────────────┐    │
│  │  - translator.py (pdf2zh)│   │  React + Tailwind 界面层       │    │
│  │  - paper_analyzer.py     │   │  src/App.tsx                  │    │
│  └────────────┬─────────────┘   │  - WorkspaceView (工作台)      │    │
│               │                 │  - PaperAnalysisPanel (解析)   │    │
│               ▼                 │  - GlossaryView (三层词库)     │    │
│     SQLite / MySQL 数据库        │  - TasksView (带日期历史)      │    │
│     + CCF 2026 本地评级库        │  - CostsView (每日/单篇账单)   │    │
│     + DeepSeek API              │  - SettingsView (引擎与字号)   │    │
│                                 └───────────────────────────────┘    │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 2. 项目目录与核心文件说明

```text
paper-translator-assistant/
├── README.md                     # GitHub 仓库主页说明
├── DEV_GUIDE.md                  # 本开发与代码学习指南
├── .gitignore                    # 隐私与构建产物过滤规则（严格忽略本地数据库与译文）
├── package.json                  # 前端依赖、Electron 脚本与 macOS 打包命令
├── electron/
│   ├── main.ts                   # Electron 主进程：macOS 毛玻璃窗口、IPC、拖拽拦截、Sidecar 管理
│   └── preload.ts                # 安全桥接脚本：通过 contextBridge 暴露 window.scholarflow
├── src/
│   ├── main.tsx                  # React 挂载入口
│   ├── App.tsx                   # 根组件：全局状态中枢、启动自动恢复上次任务、拖拽自动翻译、字号同步
│   ├── types.ts                  # 全项目共享的 TypeScript 类型定义
│   ├── index.css                 # Tailwind 入口 + macOS 窗口拖拽区 (.app-drag) + 滚动条样式
│   ├── api/
│   │   └── client.ts             # 前端请求后端 http://127.0.0.1:8765 的统一 REST 封装层
│   ├── data/
│   │   └── mockData.ts           # 默认设置与示例论文演示数据
│   └── components/
│       ├── Sidebar.tsx           # 左侧毛玻璃导航栏（5 个主页面 + 浅色/深色/系统切换）
│       ├── WorkspaceView.tsx     # 翻译工作台：醒目三态切换（双语/译文/解析）、可折叠术语栏与导出
│       ├── PaperAnalysisPanel.tsx# 论文精读解析视图：CCF 2026 等级档案卡 + 8 维度精读 + 导出 .md
│       ├── GlossaryView.tsx      # 本地词库：搜索、动态领域筛选、CSV/Excel 批量导入、模板下载
│       ├── TasksView.tsx         # 翻译历史与队列：YYYY-MM-DD 日期检索、CCF 等级徽章、快速重开
│       ├── CostsView.tsx         # 费用统计与账单：DeepSeek 真实余额、每日堆叠柱图、单篇明细与导出 CSV
│       └── SettingsView.tsx      # DeepSeek API、解析/参考文献开关、全局界面字号、SQLite/MySQL 设置
├── backend/
│   ├── .venv/                    # Python 3.12 独立虚拟环境（已 .gitignore）
│   ├── requirements.txt          # Python 依赖清单（含上游兼容版本锁定）
│   ├── main.py                   # FastAPI 路由入口（词库/导入/设置/任务/解析/账单/余额/PDF 内联流）
│   ├── database.py               # SQLAlchemy 2.0 ORM 数据表定义（含平滑自动迁移旧库字段）
│   ├── glossary_engine.py        # 词边界术语匹配、Prompt 注入、DeepSeek 摘要自动抽词
│   ├── paper_analyzer.py         # 论文 8 维度结构化解析 + CCF 2026 本地硬匹配 + DBLP 标题回查
│   ├── translator.py             # pdf2zh 流水线：防图表乱码 + 跳过参考文献 + 自动触发解析 + 费用核算
│   ├── scripts/
│   │   └── parse_ccf_pdf.py      # 将《2026 CCF 官方目录》PDF 解析成 data/ccf_2026.json 的工具脚本
│   └── data/
│       ├── ccf_2026.json         # 解析自 2026 官方目录的 681 条权威期刊/会议评级库（随仓库发布）
│       ├── scholarflow.db        # 本地 SQLite 数据库（含 API Key 与历史，已 .gitignore 保护）
│       └── outputs/              # 本地生成的译文 PDF 与解析 Markdown（已 .gitignore 保护）
├── glossaries/                   # 预置的 CS / 金融科技 / 密码学可导入 CSV 词库
├── scripts/
│   └── pack-mac.mjs              # 轻量级 macOS Apple Silicon (.app) 打包与本地签名脚本
└── release/                      # 打包产物目录（已 .gitignore）
```

---

## 3. 代码里最值得学习的 8 个工程技巧

### 技巧 1：Electron 安全通信（`contextIsolation` + `preload.ts`）
- 现代 Electron 默认关闭 `nodeIntegration`，前端 React 不能直接调用 Node.js `fs`。
- 正确做法：在 [electron/main.ts](./electron/main.ts) 用 `ipcMain.handle(...)` 封装原生文件框、另存为对话框和 Finder 定位，在 [electron/preload.ts](./electron/preload.ts) 通过 `contextBridge.exposeInMainWorld('scholarflow', ...)` 只暴露白名单方法。

### 技巧 2：macOS 原生窗口质感、深色模式与全局字号缩放
- [electron/main.ts](./electron/main.ts) 开启 `titleBarStyle: 'hiddenInset'` 与 `vibrancy: 'sidebar'`，让左侧栏呈现出 macOS 原生毛玻璃效果。
- 深色模式同时同步两层：`window.scholarflow.setTheme()` 同步 macOS 原生窗口底色 + `<html>` 切换 Tailwind `dark` 类名。
- 全局字号调节利用了 Tailwind CSS 基于 `rem` 的特点：只需在 [src/App.tsx](./src/App.tsx) 动态设置 `document.documentElement.style.fontSize = '${size}px'`，全软件所有页面都会丝滑等比缩放。

### 技巧 3：PDF 在 `<iframe>` 内联预览防白屏
- 见 [backend/main.py](./backend/main.py) 的 `get_translated_pdf()`：**不要给 `FileResponse` 传 `filename` 参数**，否则 FastAPI 会自动附带 `Content-Disposition: attachment`，导致 Chromium `<iframe>` 触发下载而不是渲染（白屏）。必须显式传 `headers={"Content-Disposition": "inline"}`。

### 技巧 4：解决 `pdf2zh` 论文矢量图表内文字乱码
- 见 [backend/translator.py](./backend/translator.py)：调用 `pdf2zh` 时传入 `--skip-subset-fonts`，避免字体子集化破坏 matplotlib / LaTeX 矢量图的内嵌字形索引。

### 技巧 5：精准跳过参考文献（References）且不误伤附录（Appendix）
- 见 [backend/translator.py](./backend/translator.py) 的 `_detect_reference_regions()` 与 `_restore_partial_reference_regions()`：
  1. 用 PyMuPDF 合并同一 `y` 坐标的文本片段（兼容 LaTeX 拆分的 `A` + `ADDITIONAL PROOFS`），识别 `References` 范围和后面的 `Appendix`；
  2. 纯参考文献页直接通过 `-p` 参数排除，不花 DeepSeek Token；
  3. 上半页正文 + 下半页参考文献的混合页，翻译后用 `show_pdf_page(..., clip=ref_rect)` 从原 PDF 精准裁剪贴回参考文献区域。

### 技巧 6：CCF 2026 本地权威硬匹配（零幻觉）
- 见 [backend/paper_analyzer.py](./backend/paper_analyzer.py)：绝不让大模型靠记忆盲猜 CCF 等级（避免停留在旧版目录），而是先从 PDF 首页/页眉提取出处（预印本则自动通过 DBLP 免费 API 回查正式发表出处），再与本地 681 条 [backend/data/ccf_2026.json](./backend/data/ccf_2026.json)（含曾用名别名与 DBLP slug）做硬匹配。

### 技巧 7：Electron 33 拖拽文件防坑（`webUtils.getPathForFile` + `will-navigate`）
- Electron 32+ 移除了渲染进程的 `File.path`，正确做法是在 [electron/preload.ts](./electron/preload.ts) 调用 `webUtils.getPathForFile(file)` 获取拖入文件的真实磁盘路径；
- 同时在 [electron/main.ts](./electron/main.ts) 拦截 `will-navigate` 与 macOS `open-file`，防止拖到内嵌 PDF `<iframe>` 上时覆盖整个应用，并顺带支持拖到程序坞 Dock 图标上翻译。

### 技巧 8：SQLAlchemy 兼容 SQLite / MySQL 与旧库平滑自动迁移
- 见 [backend/database.py](./backend/database.py)：所有业务代码均通过 ORM 模型操作；服务启动时在 `init_db()` 中通过 `PRAGMA table_info` 自动检测并 `ALTER TABLE` 补齐新增字段，升级功能不会丢失已有历史记录与词库。

---

## 4. 常见二次开发改造指南

### 如何修改翻译或论文解析提示词（Prompt）？
- 修改翻译 Prompt：打开 [backend/translator.py](./backend/translator.py) 中的 `_create_prompt_file()`；
- 修改论文 8 维度解析 Prompt：打开 [backend/paper_analyzer.py](./backend/paper_analyzer.py) 中的 `generate_paper_analysis()`。

### 如何新增一个左侧导航页面？
1. 在 [src/types.ts](./src/types.ts) 的 `NavTab` 联合类型中新增页面 ID；
2. 在 `src/components/` 新建对应 `.tsx` 组件；
3. 在 [src/components/Sidebar.tsx](./src/components/Sidebar.tsx) 的 `navItems` 数组添加导航项；
4. 在 [src/App.tsx](./src/App.tsx) 添加对应的条件渲染。

### 如何更新未来年份的 CCF 官方目录？
将新版 CCF 目录 PDF 放到任意目录，执行：
```bash
./backend/.venv/bin/python backend/scripts/parse_ccf_pdf.py /path/to/new_ccf_catalog.pdf
```

---

## 5. 日常开发、隐私核查与重新打包命令

在项目根目录执行：

```bash
# 1. 开发模式（前端热更新 + 自动启动桌面窗口）
npm run dev

# 2. 仅编译前端与 Electron 主进程
npm run build

# 3. 打包生成 macOS 独立应用 release/mac-arm64/文献翻译助手.app
npm run pack:mac

# 4. 推送 GitHub 前自检（确认 .db、outputs/、.venv 等隐私与大文件均已被忽略）
git status
```

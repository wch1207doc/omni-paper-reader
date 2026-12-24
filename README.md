# 文献翻译助手（Paper Translator Assistant）

一款面向**计算机科学（CS）研究方向**的 macOS 本地桌面端文献翻译与精读工具，基于 **Electron + React + TypeScript + FastAPI + SQLAlchemy + PDFMathTranslate + DeepSeek API** 构建。

## 核心特性

- **原版排版中文 PDF 翻译**：集成 `PDFMathTranslate (pdf2zh)`，完整保留论文双栏排版、LaTeX 数学公式与图表坐标，内置 `--skip-subset-fonts` 彻底解决矢量图内文字乱码问题。
- **精准跳过参考文献（References）**：使用 PyMuPDF 自动定位 `References` 起始页与混合页纵坐标，跳过纯参考文献页并精准还原混合页下半部分的原文引用（同时智能保护其后的 `Appendix` 附录不被跳过）。
- **三层计算机本地术语库**：支持全局基础词库、子领域分类词库（预置 CS / 金融科技 / 密码学 CSV 词库）以及翻译前自动扫描摘要抽取本文专有名词，动态注入 DeepSeek Prompt；支持 **Excel (`.xlsx`) / `.csv` / `.json`** 一键批量导入。
- **论文结构化精读 + CCF 2026 权威等级评定**：内置解析自《2026 年 CCF 推荐国际学术会议和期刊目录》的 681 条本地权威数据（结合 DBLP 标题回查），自动评定期刊/会议名称、类型、学科大类与 `CCF-A/B/C` 等级，并生成 8 维度精读笔记（支持一键导出 Markdown）。
- **极简 macOS 桌面交互**：
  - 支持直接将 PDF **拖入窗口或程序坞图标**松手自动开始翻译；
  - 醒目三态视图切换（**双语对照 / 仅译文 / 论文解析**），右侧术语栏可随时展开或隐藏；
  - 支持**浅色 / 深色 / 跟随 macOS 系统**外观与**全局界面字号**（14 / 16 / 18 / 20px）调节；
  - 关闭重开自动恢复上次文献，内置带完整日期的「翻译历史」与按日/单篇可查的「费用统计 + DeepSeek 官方真实余额」页面。

## 快速开始（macOS Apple Silicon）

### 1. 安装前端依赖
```bash
npm install
```

### 2. 创建 Python 3.12 后端环境并安装依赖
```bash
conda create -p backend/.venv python=3.12 -y
./backend/.venv/bin/pip install -r backend/requirements.txt
```

### 3. 启动开发模式或打包独立 `.app`
```bash
# 开发模式（热更新）
npm run dev

# 编译运行
npm start

# 打包生成 macOS 独立应用 release/mac-arm64/文献翻译助手.app
npm run pack:mac
```

启动后在左侧 **「引擎设置」** 中填入你自己的 DeepSeek API Key，保存即可使用。

## 隐私与安全说明

- 所有 API Key、历史记录与本地词库均存储在你本机的 `backend/data/scholarflow.db` 中，**已加入 `.gitignore`，不会随代码提交到 GitHub**。
- 翻译生成的 PDF 与解析 Markdown 存放在 `backend/data/outputs/`，同样已被 `.gitignore` 忽略。

## 进阶学习与二次开发

详细的系统架构图、核心代码注释导航、7 个重点工程技巧以及二次开发指南请查看 **[DEV_GUIDE.md](./DEV_GUIDE.md)**。

## 致谢与协议说明

- 底层 PDF 版面分析与排版回填能力基于开源项目 [PDFMathTranslate (pdf2zh)](https://github.com/Byaidu/PDFMathTranslate)（AGPL-3.0）。
- CCF 2026 评级数据整理自中国计算机学会《推荐国际学术会议和期刊目录（2026年）》。

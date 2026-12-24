/**
 * src/types.ts — 全项目共享的 TypeScript 类型定义
 *
 * 教学说明：
 * 把所有数据结构（导航页、阅读模式、术语、翻译任务、论文解析与 CCF 评级、费用统计、
 * 系统设置以及 Electron preload 注入的 window.scholarflow 接口）集中定义在一处，
 * 让组件之间传递 props 与对接后端 JSON 时获得完整的自动补全与编译期类型检查。
 */
export type NavTab = 'workspace' | 'glossary' | 'tasks' | 'costs' | 'settings';
// 移除了用处不大的「仅原文」，改为「双语对照 / 仅译文 / 论文解析」三态核心工作视图
export type ReaderMode = 'bilingual' | 'zh' | 'analysis';
export type ThemeMode = 'system' | 'light' | 'dark';
export type TermStrategy = 'force' | 'keep_en' | 'first_en';
export type GlossaryDomain = '通用 CS' | 'NLP & LLM' | 'CV' | 'Systems' | 'Security';

export interface GlossaryTerm {
  id: string;
  en: string;
  zh: string;
  strategy: TermStrategy;
  domain: GlossaryDomain;
  source: 'global' | 'auto_paper';
  note?: string;
}

export interface CcfRating {
  rank: string;
  venueName: string;
  venueAbbr?: string;
  fullName?: string;
  venueType: string;
  category: string;
  publisher?: string;
  dblpUrl?: string;
  matchSource?: string;
  catalogYear?: number;
}

export interface PaperAnalysis {
  title?: string;
  titleEn?: string;
  authors?: string;
  year?: string;
  detectedVenue?: string;
  venueAbbr?: string;
  codeUrl?: string;
  tldr?: string;
  motivation?: string;
  contributions?: string[];
  methodology?: string;
  keyFormulas?: { formula: string; explanation: string }[];
  experiments?: string;
  limitations?: string;
  keyConcepts?: { term: string; desc: string }[];
  furtherReading?: string[];
  ccfRating?: CcfRating;
  markdown?: string;
  markdownPath?: string;
  error?: string;
}

export interface DailyCostStat {
  date: string;
  translateCostRmb: number;
  analysisCostRmb: number;
  totalCostRmb: number;
  paperCount: number;
}

export interface CostSummary {
  totalCostRmb: number;
  translateCostRmb: number;
  analysisCostRmb: number;
  todayCostRmb: number;
  translatedCount: number;
  analyzedCount: number;
  analysisTokens: number;
  dailyStats?: DailyCostStat[];
}

export interface TranslationTask {
  id: string;
  fileName: string;
  filePath?: string;
  outputDualPath?: string | null;
  outputMonoPath?: string | null;
  pages: number;
  domain: GlossaryDomain;
  status: 'completed' | 'translating' | 'queued' | 'failed';
  progress: number;
  stage?: string;
  matchedTerms: number;
  costEstimate: string;
  translateCostRmb?: number;
  analysisCostRmb?: number;
  analysisInputTokens?: number;
  analysisOutputTokens?: number;
  duration?: string | null;
  errorMessage?: string | null;
  analysisStatus?: 'none' | 'generating' | 'completed' | 'failed';
  analysis?: PaperAnalysis | null;
  createdAt: string;
}

export interface AppSettings {
  deepseekApiKey: string;
  deepseekBaseUrl: string;
  deepseekModel: 'deepseek-chat' | 'deepseek-reasoner';
  concurrency: number;
  outputDualPdf: boolean;
  outputMonoPdf: boolean;
  autoExtractTerms: boolean;
  protectMathAndCode: boolean;
  skipReferences: boolean;
  autoGenerateAnalysis: boolean;
  /** 全局界面基准字号（px）：14 紧凑 / 16 标准 / 18 舒适大号 / 20 超大 */
  uiFontSize: number;
  dbType: 'sqlite' | 'mysql';
  mysqlHost: string;
  mysqlPort: string;
  mysqlDatabase: string;
  mysqlUser: string;
  mysqlPassword: string;
}

export interface ActivePdfDocument {
  fileName: string;
  filePath?: string;
  blobUrl?: string;
  sizeLabel: string;
  pages: number;
  isDemo: boolean;
  /** 如果该文档已提交给后端翻译，记录对应的 taskId 与译文预览地址 */
  taskId?: string;
  translatedMonoUrl?: string;
  translatedDualUrl?: string;
  outputDualPath?: string | null;
  outputMonoPath?: string | null;
}

export interface OpenedPdfFile {
  filePath: string;
  fileName: string;
  sizeBytes: number;
  bytes: Uint8Array;
}

export interface NativeThemeState {
  shouldUseDarkColors: boolean;
  themeSource: ThemeMode;
}

export interface ExportPdfResult {
  ok: boolean;
  canceled: boolean;
  savedPath?: string;
  reason?: 'missing';
}

declare global {
  interface Window {
    scholarflow?: {
      openPdfDialog: () => Promise<OpenedPdfFile | null>;
      getPathForFile: (file: File) => string;
      readPdfByPath: (filePath: string) => Promise<OpenedPdfFile | null>;
      onPdfDroppedPath: (callback: (filePath: string) => void) => () => void;
      exportPdfDialog: (sourcePath: string, defaultFileName: string) => Promise<ExportPdfResult>;
      exportMarkdownDialog: (content: string, defaultFileName: string) => Promise<ExportPdfResult>;
      revealPath: (targetPath: string) => Promise<boolean>;
      getTheme: () => Promise<NativeThemeState>;
      setTheme: (source: ThemeMode) => Promise<NativeThemeState>;
      onThemeChanged: (callback: (state: NativeThemeState) => void) => () => void;
    };
  }
}

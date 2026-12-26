/**
 * src/types.ts — 全项目共享的 TypeScript 类型定义
 *
 * 教学说明：
 * 把所有数据结构（导航页、阅读模式、术语、翻译任务、论文解析与 CCF 评级、费用统计、
 * 系统设置以及 Electron preload 注入的 window.scholarflow 接口）集中定义在一处，
 * 让组件之间传递 props 与对接后端 JSON 时获得完整的自动补全与编译期类型检查。
 */
export type NavTab =
  | 'workspace'
  | 'library'
  | 'text_translate'
  | 'glossary'
  | 'tasks'
  | 'costs'
  | 'settings'
  | 'account'
  | 'more';
export type TextTranslateDirection = 'auto' | 'en2zh' | 'zh2en';
// 移除了用处不大的「仅原文」，改为「双语对照 / 仅译文 / 论文解析」三态核心工作视图
export type ReaderMode = 'bilingual' | 'zh' | 'analysis';
export type ThemeMode = 'system' | 'light' | 'dark';
export type ColorThemeId =
  | 'chrome_blue'
  | 'chrome_mint'
  | 'chrome_lavender'
  | 'chrome_rose'
  | 'chrome_amber'
  | 'chrome_sage'
  | 'chrome_indigo'
  | 'chrome_graphite';
export type TermStrategy = 'force' | 'keep_en' | 'first_en';
export type GlossaryDomain = '通用 CS' | 'NLP & LLM' | 'CV' | 'Systems' | 'Security';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  role: string;
  createdAt: string;
}

export interface SystemInfo {
  mode: 'local' | 'cloud';
  appVersion?: string;
  minShellVersion?: string;
  releaseNotes?: string;
  downloadUrl?: string;
  webBundleUrl?: string;
  platformDownloads?: {
    android?: string;
    mac?: string;
    win?: string;
    web_bundle?: string;
  };
  requireAuth: boolean;
  registrationEnabled: boolean;
  maxUploadMb: number;
  maxTranslateWorkers: number;
  queue?: {
    active: number;
    queued: number;
    maxWorkers: number;
  };
}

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

export interface TextCacheItem {
  id: string;
  title?: string;
  sourceText: string;
  translatedText: string;
  direction: 'en2zh' | 'zh2en';
  domain: string;
  preserveCode: boolean;
  protectedTokens: string[];
  matchedTerms: GlossaryTerm[];
  model?: string;
  costRmb?: number;
  hitCount: number;
  createdAt: string;
  lastUsedAt: string;
}

export interface CacheStats {
  textCacheCount: number;
  textCacheBytes: number;
  pdfCacheCount: number;
  pdfCacheBytes: number;
  dbBytes?: number;
  totalBytes: number;
  retentionDays: number;
  autoCleanPdfCache: boolean;
  dataDir?: string;
  dbPath?: string;
  outputDir?: string;
}

export interface TextTranslationLog {
  id: string;
  sourcePreview: string;
  direction: 'en2zh' | 'zh2en';
  domain: string;
  charCount: number;
  inputTokens: number;
  outputTokens: number;
  costRmb: number;
  model: string;
  createdAt: string;
}

export interface DailyCostStat {
  date: string;
  translateCostRmb: number;
  analysisCostRmb: number;
  textTranslateCostRmb: number;
  totalCostRmb: number;
  paperCount: number;
  textTranslateCount: number;
}

export interface CostSummary {
  totalCostRmb: number;
  translateCostRmb: number;
  analysisCostRmb: number;
  textTranslateCostRmb: number;
  todayCostRmb: number;
  translatedCount: number;
  analyzedCount: number;
  analysisTokens: number;
  textTranslateCount: number;
  textTranslateTokens: number;
  dailyStats?: DailyCostStat[];
  textLogs?: TextTranslationLog[];
}

export type FolderColor = 'blue' | 'purple' | 'emerald' | 'amber' | 'rose' | 'teal';

export interface PaperFolder {
  id: string;
  name: string;
  color: FolderColor;
  createdAt: string;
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
  translateModel?: string;
  analysisModel?: string;
  duration?: string | null;
  errorMessage?: string | null;
  analysisStatus?: 'none' | 'generating' | 'completed' | 'failed';
  analysis?: PaperAnalysis | null;
  folderId?: string | null;
  isStarred?: boolean;
  keepForever?: boolean;
  tags?: string[];
  userNote?: string;
  createdAt: string;
}

export type LlmProviderId =
  | 'deepseek'
  | 'qwen'
  | 'doubao'
  | 'zhipu'
  | 'kimi'
  | 'openai'
  | 'custom';

export interface LlmProviderProfile {
  name: string;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface AppSettings {
  /** 当前启用的大模型服务商（DeepSeek / 通义千问 / 豆包 / 智谱 / Kimi / OpenAI / 自定义） */
  activeProvider: LlmProviderId;
  /** 各服务商独立保存的 API Key、Base URL 与模型名称（切换互不覆盖） */
  providerProfiles: Record<LlmProviderId, LlmProviderProfile>;
  deepseekApiKey: string;
  deepseekBaseUrl: string;
  deepseekModel: string;
  concurrency: number;
  outputDualPdf: boolean;
  outputMonoPdf: boolean;
  autoExtractTerms: boolean;
  protectMathAndCode: boolean;
  skipReferences: boolean;
  autoGenerateAnalysis: boolean;
  /** 全局界面基准字号（px）：14 紧凑 / 16 标准 / 18 舒适大号 / 20 超大 */
  uiFontSize: number;
  /** 深浅色外观模式（全端云同步） */
  themeMode?: ThemeMode;
  /** Chrome 风格软件主题配色 */
  colorTheme: ColorThemeId;
  /** 本地翻译缓存保留天数（7 / 30 / 90 / 180，0 为永不自动删除） */
  cacheRetentionDays: number;
  /** 到期是否同时清理旧 PDF 译文文件（保留费用统计账单） */
  autoCleanPdfCache: boolean;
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

export interface UserDeviceSession {
  id: string;
  deviceId: string;
  deviceName: string;
  platform: 'macos' | 'windows' | 'android' | 'ios' | 'web' | string;
  appVersion?: string;
  ipAddress?: string;
  isOnline: boolean;
  isCurrent: boolean;
  lastActiveAt: string;
  createdAt?: string;
}

export interface LocalPaperCacheInfo {
  dirPath: string;
  fileCount: number;
  totalBytes: number;
}

declare global {
  interface Window {
    scholarflow?: {
      platform?: string;
      openPdfDialog: () => Promise<OpenedPdfFile | null>;
      getPathForFile: (file: File) => string;
      readPdfByPath: (filePath: string) => Promise<OpenedPdfFile | null>;
      onPdfDroppedPath: (callback: (filePath: string) => void) => () => void;
      onRequestRefresh?: (callback: () => void) => () => void;
      getShellVersion?: () => Promise<string>;
      applyHotUpdate?: (
        bundleUrl: string,
        targetVersion: string
      ) => Promise<{ ok: boolean; version?: string; sizeKb?: number; error?: string }>;
      onHotUpdateProgress?: (
        callback: (payload: { pct: number; status: string }) => void
      ) => () => void;
      exportPdfDialog: (sourcePath: string, defaultFileName: string) => Promise<ExportPdfResult>;
      exportMarkdownDialog: (content: string, defaultFileName: string) => Promise<ExportPdfResult>;
      revealPath: (targetPath: string) => Promise<boolean>;
      openExternalPath: (
        targetPath: string,
        appPath?: string | null
      ) => Promise<{ ok: boolean; error?: string }>;
      downloadAndOpenRemote?: (
        url: string,
        fileName: string,
        cacheKey: string,
        appPath?: string | null
      ) => Promise<{ ok: boolean; fromCache: boolean; localPath?: string; error?: string }>;
      getLocalPaperCacheInfo?: () => Promise<LocalPaperCacheInfo>;
      openLocalPaperCacheDir?: () => Promise<{ ok: boolean; dirPath: string; error?: string }>;
      clearLocalPaperCache?: () => Promise<{
        ok: boolean;
        deletedCount: number;
        freedBytes: number;
        dirPath: string;
      }>;
      listPdfApps: () => Promise<{ name: string; path: string }[]>;
      pickExternalApp: () => Promise<{ name: string; path: string } | null>;
      getTheme: () => Promise<NativeThemeState>;
      setTheme: (source: ThemeMode) => Promise<NativeThemeState>;
      onThemeChanged: (callback: (state: NativeThemeState) => void) => () => void;
    };
  }
}

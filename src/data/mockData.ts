/**
 * src/data/mockData.ts — 默认初始配置与示例演示数据
 *
 * 教学说明：
 * 仅用于首次未连接后端或点击「返回示例」时的前端展示兜底；
 * 真实运行后所有词库、设置、历史记录均持久化在本地 SQLite/MySQL 中（不提交到 Git）。
 */
import { AppSettings, GlossaryTerm, TranslationTask } from '../types';

export const INITIAL_GLOSSARY: GlossaryTerm[] = [
  {
    id: 't1',
    en: 'Transformer',
    zh: 'Transformer',
    strategy: 'keep_en',
    domain: 'NLP & LLM',
    source: 'global',
    note: '架构专有名词，建议全文保留英文',
  },
  {
    id: 't2',
    en: 'Ablation Study',
    zh: '消融实验',
    strategy: 'force',
    domain: '通用 CS',
    source: 'global',
    note: '计算机论文高频固定译法',
  },
  {
    id: 't3',
    en: 'Residual Connection',
    zh: '残差连接',
    strategy: 'force',
    domain: '通用 CS',
    source: 'global',
  },
  {
    id: 't4',
    en: 'Layer Normalization',
    zh: '层归一化',
    strategy: 'force',
    domain: 'NLP & LLM',
    source: 'global',
  },
  {
    id: 't5',
    en: 'Throughput',
    zh: '吞吐量',
    strategy: 'force',
    domain: 'Systems',
    source: 'global',
  },
  {
    id: 't6',
    en: 'Ground Truth',
    zh: '真值',
    strategy: 'force',
    domain: '通用 CS',
    source: 'global',
  },
  {
    id: 't7',
    en: 'Zero-shot',
    zh: '零样本',
    strategy: 'first_en',
    domain: 'NLP & LLM',
    source: 'global',
    note: '首次出现写作「零样本（Zero-shot）」',
  },
  {
    id: 't8',
    en: 'Scaled Dot-Product Attention',
    zh: '缩放点积注意力',
    strategy: 'force',
    domain: 'NLP & LLM',
    source: 'auto_paper',
    note: '本文摘要自动抽取',
  },
  {
    id: 't9',
    en: 'Multi-Head Attention',
    zh: '多头注意力',
    strategy: 'force',
    domain: 'NLP & LLM',
    source: 'auto_paper',
    note: '本文摘要自动抽取',
  },
  {
    id: 't10',
    en: 'BLEU',
    zh: 'BLEU',
    strategy: 'keep_en',
    domain: 'NLP & LLM',
    source: 'auto_paper',
    note: '评测指标缩写，保留英文',
  },
];

export const INITIAL_TASKS: TranslationTask[] = [
  {
    id: 'task-1',
    fileName: 'Attention_Is_All_You_Need.pdf',
    pages: 15,
    domain: 'NLP & LLM',
    status: 'completed',
    progress: 100,
    matchedTerms: 42,
    costEstimate: '¥0.09',
    duration: '18.4s',
    createdAt: '今天 14:20',
  },
  {
    id: 'task-2',
    fileName: 'DeepSeek-R1_Incentivizing_Reasoning.pdf',
    pages: 22,
    domain: 'NLP & LLM',
    status: 'translating',
    progress: 68,
    matchedTerms: 31,
    costEstimate: '¥0.14',
    createdAt: '今天 14:35',
  },
  {
    id: 'task-3',
    fileName: 'FlashAttention-2_Faster_Attention.pdf',
    pages: 17,
    domain: 'Systems',
    status: 'queued',
    progress: 0,
    matchedTerms: 0,
    costEstimate: '预估 ¥0.11',
    createdAt: '今天 14:42',
  },
];

export const INITIAL_SETTINGS: AppSettings = {
  deepseekApiKey: '',
  deepseekBaseUrl: 'https://api.deepseek.com',
  deepseekModel: 'deepseek-chat',
  concurrency: 8,
  outputDualPdf: true,
  outputMonoPdf: true,
  autoExtractTerms: true,
  protectMathAndCode: true,
  skipReferences: true,
  autoGenerateAnalysis: true,
  uiFontSize: 16,
  dbType: 'sqlite',
  mysqlHost: '127.0.0.1',
  mysqlPort: '3306',
  mysqlDatabase: 'scholarflow',
  mysqlUser: 'root',
  mysqlPassword: '',
};

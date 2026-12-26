/**
 * WorkspaceView.tsx — 核心翻译工作台页面
 *
 * 教学说明：
 * 本页面分为三大区域：
 * 1. 顶部统一工具栏：文件信息、三态视图切换（双语对照 / 仅译文 / 仅原文）、导入/导出按钮。
 * 2. 中间双栏阅读区：
 *    - 未导入本地 PDF 时，展示内置的可交互示例论文（支持点击术语联动右侧栏，改完译法实时生效）；
 *    - 点击「导入 PDF」后，左栏直接通过 <iframe> 渲染本地真实 PDF，右栏预留给下一步的翻译引擎。
 * 3. 右侧术语抽屉：展示本页命中的术语，支持行内修改策略（强制译名 / 保留英文 / 首次附英文）与快速新增。
 */
import React, { useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  CheckCircle2,
  Columns2,
  Download,
  FileText,
  FolderOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { getCcfBadgeStyle, PaperAnalysisPanel } from './PaperAnalysisPanel';
import {
  ActivePdfDocument,
  GlossaryDomain,
  GlossaryTerm,
  ReaderMode,
  TermStrategy,
  TranslationTask,
} from '../types';

interface WorkspaceViewProps {
  activePdf: ActivePdfDocument | null;
  activeTask?: TranslationTask;
  activeEngineLabel?: string;
  readerMode: ReaderMode;
  onChangeReaderMode: (mode: ReaderMode) => void;
  selectedDomain: GlossaryDomain;
  onChangeDomain: (domain: GlossaryDomain) => void;
  glossary: GlossaryTerm[];
  onUpdateTerm: (id: string, zh: string, strategy: TermStrategy) => void;
  onAddTerm: (term: Omit<GlossaryTerm, 'id'>) => void;
  onImportPdf: () => void;
  onStartTranslate: () => void;
  onGenerateAnalysis: () => void;
  onExportPdf: () => void;
  onExportMarkdown: () => void;
  onResetDemo: () => void;
  onNotify: (msg: string) => void;
}

const DEMO_PAGE_TERM_NAMES = [
  'Transformer',
  'Ablation Study',
  'Residual Connection',
  'Layer Normalization',
  'Throughput',
];

export const WorkspaceView: React.FC<WorkspaceViewProps> = ({
  activePdf,
  activeTask,
  activeEngineLabel = 'AI 翻译引擎',
  readerMode,
  onChangeReaderMode,
  selectedDomain,
  onChangeDomain,
  glossary,
  onUpdateTerm,
  onAddTerm,
  onImportPdf,
  onStartTranslate,
  onGenerateAnalysis,
  onExportPdf,
  onExportMarkdown,
  onResetDemo,
  onNotify,
}) => {
  // 右侧「本页命中术语」抽屉默认收起以留出最大 PDF 阅读空间，并记住用户上次的展开/收起偏好
  const [showTermInspector, setShowTermInspector] = useState<boolean>(
    () => localStorage.getItem('scholarflow:showTermInspector') === 'true'
  );
  const toggleTermInspector = (next?: boolean) => {
    setShowTermInspector((prev) => {
      const value = typeof next === 'boolean' ? next : !prev;
      localStorage.setItem('scholarflow:showTermInspector', String(value));
      return value;
    });
  };

  const [selectedTermEn, setSelectedTermEn] = useState<string>('Ablation Study');
  const [isRetranslating, setIsRetranslating] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickEn, setQuickEn] = useState('');
  const [quickZh, setQuickZh] = useState('');

  const pageMatchedTerms = glossary.filter((t) =>
    DEMO_PAGE_TERM_NAMES.some((name) => name.toLowerCase() === t.en.toLowerCase())
  );

  const activeTerm =
    glossary.find((t) => t.en.toLowerCase() === selectedTermEn.toLowerCase()) ||
    pageMatchedTerms[0];

  const [editZh, setEditZh] = useState(activeTerm?.zh ?? '');
  const [editStrategy, setEditStrategy] = useState<TermStrategy>(activeTerm?.strategy ?? 'force');

  const handleSelectTerm = (term: GlossaryTerm) => {
    setSelectedTermEn(term.en);
    setEditZh(term.zh);
    setEditStrategy(term.strategy);
    // 点击论文里的高亮术语时自动展开右侧术语栏，方便直接修改译法
    toggleTermInspector(true);
  };

  const getTermDisplayZh = (enName: string, fallback: string) => {
    const found = glossary.find((t) => t.en.toLowerCase() === enName.toLowerCase());
    if (!found) return fallback;
    if (found.strategy === 'keep_en') return found.en;
    if (found.strategy === 'first_en') return `${found.zh}（${found.en}）`;
    return found.zh || fallback;
  };

  const handleSaveTerm = () => {
    if (!activeTerm) return;
    const finalZh = editStrategy === 'keep_en' ? activeTerm.en : editZh.trim() || activeTerm.en;
    onUpdateTerm(activeTerm.id, finalZh, editStrategy);
    triggerRetranslate(`已更新「${activeTerm.en} → ${finalZh}」并刷新本页译文`);
  };

  const triggerRetranslate = (doneMsg: string) => {
    setIsRetranslating(true);
    setTimeout(() => {
      setIsRetranslating(false);
      onNotify(doneMsg);
    }, 650);
  };

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickEn.trim()) return;
    const isKeep = !quickZh.trim();
    onAddTerm({
      en: quickEn.trim(),
      zh: isKeep ? quickEn.trim() : quickZh.trim(),
      strategy: isKeep ? 'keep_en' : 'force',
      domain: selectedDomain,
      source: 'global',
    });
    setQuickEn('');
    setQuickZh('');
    setQuickAddOpen(false);
    onNotify(`已将「${quickEn.trim()}」加入本地词库`);
  };

  const strategyLabel = (s: TermStrategy) => {
    if (s === 'keep_en') return '保留英文';
    if (s === 'first_en') return '首次附英文';
    return '强制译名';
  };

  // 未加载任何文献时的干净空工作台状态（默认不预加载旧文献或示例页）
  if (!activePdf) {
    return (
      <div className="flex-1 min-w-0 h-full flex flex-col app-canvas transition-colors duration-200">
        <header className="app-drag min-h-[3.5rem] shrink-0 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">文献翻译</h1>
            <span className="hidden md:inline text-xs text-zinc-400">拖入或选择 PDF 文献即可开始翻译</span>
          </div>
          <div className="app-no-drag flex items-center gap-2">
            <select
              value={selectedDomain}
              onChange={(e) => onChangeDomain(e.target.value as GlossaryDomain)}
              className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-xs text-zinc-700 dark:text-zinc-200"
            >
              <option value="NLP & LLM">词库：NLP & LLM</option>
              <option value="通用 CS">词库：通用 CS</option>
              <option value="CV">词库：计算机视觉</option>
              <option value="Systems">词库：系统与架构</option>
              <option value="Security">词库：安全与密码学</option>
            </select>
            <button
              onClick={onImportPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm transition-colors"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>选择 PDF</span>
            </button>
          </div>
        </header>

        <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
          <div className="w-full max-w-lg rounded-3xl border-2 border-dashed border-zinc-300 dark:border-zinc-700 bg-white/85 dark:bg-zinc-900/80 p-6 sm:p-10 text-center space-y-5 shadow-sm">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <FileText className="w-8 h-8" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                准备翻译一篇新文献
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-6">
                直接把本地英文 PDF 拖进窗口，或点击下方按钮选择文件。翻译完成后会自动按中文标题归档文件夹、生成悬停简介与 CCF 2026 等级评定。
              </p>
            </div>
            <button
              onClick={onImportPdf}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium shadow-sm transition-colors"
            >
              <FolderOpen className="w-4 h-4" />
              <span>选择本地 PDF 文献</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col app-canvas transition-colors duration-200">
      {/* Unified Responsive Toolbar */}
      <header className="app-drag min-h-[3.5rem] shrink-0 px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        {/* Document Title */}
        <div className="app-no-drag flex items-center gap-2 min-w-0">
          <span className="w-6 h-6 rounded-md bg-red-500/15 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
            <FileText className="w-3.5 h-3.5" />
          </span>
          <span className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100 truncate max-w-[190px]">
            {activePdf.fileName}
          </span>
          <span className="hidden xl:inline-block text-[11px] px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400">
            {activePdf.isDemo ? '示例论文' : activePdf.sizeLabel}
          </span>
            <button
              onClick={onResetDemo}
              className="text-[11px] text-zinc-500 hover:text-blue-600 dark:hover:text-blue-400 hover:underline"
            >
              清空当前
            </button>
        </div>

        {/* 醒目的三态视图切换栏：双语对照 / 仅译文 / 论文解析（已移除「仅原文」） */}
        <div className="app-no-drag inline-flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-800/95 border border-zinc-200/90 dark:border-zinc-700/80 shadow-inner">
          {(
            [
              { id: 'bilingual', label: '双语对照', icon: <Columns2 className="w-3.5 h-3.5" /> },
              { id: 'zh', label: '仅译文', icon: <FileText className="w-3.5 h-3.5" /> },
              { id: 'analysis', label: '论文解析', icon: <Sparkles className="w-3.5 h-3.5" /> },
            ] as { id: ReaderMode; label: string; icon: React.ReactNode }[]
          ).map((tab) => {
            const active = readerMode === tab.id;
            const ccfRank = activeTask?.analysis?.ccfRating?.rank;
            return (
              <button
                key={tab.id}
                onClick={() => onChangeReaderMode(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  active
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white hover:bg-white/70 dark:hover:bg-zinc-700/60'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
                {tab.id === 'analysis' && ccfRank && (
                  <span
                    className={`ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold border ${
                      active
                        ? 'bg-white/20 text-white border-white/30'
                        : getCcfBadgeStyle(ccfRank)
                    }`}
                  >
                    {ccfRank}
                  </span>
                )}
                {tab.id === 'analysis' && activeTask?.analysisStatus === 'generating' && (
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                )}
              </button>
            );
          })}
        </div>

        {/* Right Primary Actions */}
        <div className="app-no-drag flex items-center gap-2 shrink-0">
          <button
            onClick={() => toggleTermInspector()}
            title={showTermInspector ? '隐藏右侧术语面板' : '打开本页命中术语面板'}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
              showTermInspector
                ? 'bg-blue-500/15 border-blue-500/40 text-blue-600 dark:text-blue-400'
                : 'bg-white dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-700/80'
            }`}
          >
            {showTermInspector ? (
              <PanelRightClose className="w-3.5 h-3.5" />
            ) : (
              <PanelRightOpen className="w-3.5 h-3.5" />
            )}
            <span>术语栏</span>
          </button>
          <button
            onClick={onImportPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-700/80 transition-colors"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>导入 PDF</span>
          </button>
          <button
            onClick={onExportPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出 PDF</span>
          </button>
        </div>
      </header>

      {/* Pipeline Status & Domain Strip */}
      <div className="px-4 py-2 bg-white/50 dark:bg-zinc-900/50 border-b border-zinc-200/80 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5" />
            版面分析
          </span>
          <ArrowRight className="w-3 h-3 text-zinc-400" />
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5" />
            术语抽取 (+3)
          </span>
          <ArrowRight className="w-3 h-3 text-zinc-400" />
          <span
            className={`inline-flex items-center gap-1 font-medium ${
              isRetranslating
                ? 'text-blue-600 dark:text-blue-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {isRetranslating ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            {isRetranslating ? `${activeEngineLabel} 重译中...` : `${activeEngineLabel} 并发翻译`}
          </span>
          <ArrowRight className="w-3 h-3 text-zinc-400" />
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5" />
            PDF 原版回填
          </span>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={selectedDomain}
            onChange={(e) => onChangeDomain(e.target.value as GlossaryDomain)}
            className="px-2 py-1 rounded-md bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-xs text-zinc-700 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="NLP & LLM">领域词库：NLP & LLM</option>
            <option value="通用 CS">领域词库：通用 CS</option>
            <option value="CV">领域词库：计算机视觉 (CV)</option>
            <option value="Systems">领域词库：系统与架构</option>
            <option value="Security">领域词库：安全与隐私</option>
          </select>
          <button
            onClick={() => {
              if (!activePdf.isDemo) {
                onStartTranslate();
              } else {
                triggerRetranslate('已使用最新本地词库重新翻译当前页');
              }
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-700 transition-colors"
          >
            <RefreshCw className={`w-3 h-3 ${isRetranslating ? 'animate-spin' : ''}`} />
            {activePdf.isDemo ? '重译本页' : '重新翻译'}
          </button>
        </div>
      </div>

      {/* Main Split Reader + Right Glossary Inspector */}
      <div className="flex-1 min-h-0 flex">
        {/* PDF Reader / Analysis Canvas */}
        <div className="flex-1 min-w-0 overflow-y-auto p-5">
          {readerMode === 'analysis' ? (
            <PaperAnalysisPanel
              fileName={activePdf.fileName}
              isDemo={activePdf.isDemo}
              analysisStatus={activeTask?.analysisStatus}
              analysis={activeTask?.analysis}
              onGenerateAnalysis={onGenerateAnalysis}
              onExportMarkdown={onExportMarkdown}
            />
          ) : !activePdf.isDemo && activePdf.blobUrl ? (
            <div
              className={`h-full min-h-[560px] grid gap-4 ${
                readerMode === 'bilingual' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
              }`}
            >
              {readerMode === 'bilingual' && (
                <div className="flex flex-col rounded-xl overflow-hidden bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm">
                  <div className="px-3.5 py-2 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400 flex items-center justify-between">
                    <span className="font-medium text-zinc-700 dark:text-zinc-200">本地原文 PDF</span>
                    <span className="font-mono">{activePdf.sizeLabel}</span>
                  </div>
                  <iframe
                    src={activePdf.blobUrl}
                    title="Original PDF"
                    className="w-full flex-1 bg-white"
                  />
                </div>
              )}
              {(
                activePdf.translatedMonoUrl ? (
                  <div className="flex flex-col rounded-xl overflow-hidden bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm">
                    <div className="px-3.5 py-2 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400 flex items-center justify-between">
                      <span className="font-medium text-blue-600 dark:text-blue-400">
                        译文 PDF（PDFMathTranslate 原版回填）
                      </span>
                      <button
                        onClick={onExportPdf}
                        className="text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        下载 / 导出 PDF
                      </button>
                    </div>
                    <iframe
                      src={activePdf.translatedMonoUrl}
                      title="Translated PDF"
                      className="w-full flex-1 bg-white"
                    />
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center rounded-xl bg-white dark:bg-zinc-900 border border-dashed border-zinc-300 dark:border-zinc-700 p-8 text-center space-y-4">
                    <div className="w-12 h-12 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                      <Sparkles className="w-6 h-6" />
                    </div>
                    {activeTask && (activeTask.status === 'translating' || activeTask.status === 'queued') ? (
                      <div className="space-y-3 w-full max-w-sm">
                        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {activeTask.stage || '正在翻译中...'}
                        </h3>
                        <div className="w-full h-2 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                          <div
                            className="h-full bg-blue-600 rounded-full transition-all duration-300"
                            style={{ width: `${Math.max(8, activeTask.progress)}%` }}
                          />
                        </div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 font-mono">
                          进度 {activeTask.progress}% · 云端版面检测模型已本地常驻就绪，正在执行原版排版翻译
                        </p>
                      </div>
                    ) : activeTask?.status === 'failed' ? (
                      <div className="space-y-3 max-w-sm">
                        <h3 className="text-sm font-semibold text-red-600 dark:text-red-400">
                          翻译未成功
                        </h3>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-5 break-words">
                          {activeTask.errorMessage || `请检查当前引擎（${activeEngineLabel}）的 API Key 与网络`}
                        </p>
                        <button
                          onClick={onStartTranslate}
                          className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium shadow-sm transition-colors"
                        >
                          重试翻译
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="space-y-1 max-w-sm">
                          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            本地 PDF 已就绪
                          </h3>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-5">
                            将自动调用 PyMuPDF 抽取摘要术语 → 注入本地 CS 词库 → 使用 PDFMathTranslate + {activeEngineLabel} 生成原版排版中文 PDF。
                          </p>
                        </div>
                        <button
                          onClick={onStartTranslate}
                          className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium shadow-sm transition-colors"
                        >
                          开始翻译此文献
                        </button>
                      </>
                    )}
                  </div>
                )
              )}
            </div>
          ) : (
            /* Demo Bilingual CS Paper Sheets matching the concept design */
            <div
              className={`grid gap-5 mx-auto ${
                readerMode === 'bilingual'
                  ? 'grid-cols-1 xl:grid-cols-2 max-w-[1160px]'
                  : 'grid-cols-1 max-w-[660px]'
              }`}
            >
              {/* Original English Sheet */}
              {readerMode === 'bilingual' && (
                <article className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-7 space-y-4">
                  <div className="flex items-center justify-between pb-2.5 border-b border-zinc-100 dark:border-zinc-800 text-[11px] text-zinc-400">
                    <span>原文 PDF · 第 3 / 15 页</span>
                    <span className="font-mono">Original Layout</span>
                  </div>

                  <div className="space-y-1">
                    <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                      3.2 Attention
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Scaled Dot-Product Attention &amp; Multi-Head Attention
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-[12.5px] leading-6 text-zinc-700 dark:text-zinc-300">
                    <p>
                      We propose a new simple network architecture, the{' '}
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Transformer');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Transformer' ? 'term-highlight-active' : ''
                        }`}
                      >
                        Transformer
                      </span>
                      , based solely on attention mechanisms, dispensing with recurrence and
                      convolutions entirely.
                    </p>
                    <p>
                      In our{' '}
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Ablation Study');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Ablation Study' ? 'term-highlight-active' : ''
                        }`}
                      >
                        ablation study
                      </span>
                      , each sub-layer employs a{' '}
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Residual Connection');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Residual Connection' ? 'term-highlight-active' : ''
                        }`}
                      >
                        residual connection
                      </span>{' '}
                      followed by{' '}
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Layer Normalization');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Layer Normalization' ? 'term-highlight-active' : ''
                        }`}
                      >
                        layer normalization
                      </span>{' '}
                      to improve{' '}
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Throughput');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Throughput' ? 'term-highlight-active' : ''
                        }`}
                      >
                        throughput
                      </span>
                      .
                    </p>
                  </div>

                  {/* Preserved Math Equation */}
                  <div className="py-3 px-4 rounded-lg bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/70 dark:border-zinc-700/60 text-center font-mono text-xs text-zinc-800 dark:text-zinc-200">
                    Attention(Q, K, V) = softmax( QK<sup>T</sup> / √d<sub>k</sub> ) V
                    <span className="ml-4 text-zinc-400">(1)</span>
                  </div>

                  {/* Diagram Block */}
                  <div className="rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 p-4 flex flex-col items-center gap-2">
                    <div className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                      Scaled Dot-Product Attention
                    </div>
                    <div className="flex flex-col items-center gap-1.5 text-[11px] font-mono">
                      <div className="px-4 py-1 rounded bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-500/30">
                        MatMul
                      </div>
                      <div className="text-zinc-400">↑</div>
                      <div className="px-4 py-1 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                        SoftMax
                      </div>
                      <div className="text-zinc-400">↑</div>
                      <div className="px-4 py-1 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                        Scale &amp; Mask (opt.)
                      </div>
                      <div className="text-zinc-400">↑</div>
                      <div className="flex gap-4 text-zinc-500 dark:text-zinc-400 pt-0.5">
                        <span>Q</span>
                        <span>K</span>
                        <span>V</span>
                      </div>
                    </div>
                  </div>
                </article>
              )}

              {/* Translated Chinese Sheet */}
              {(
                <article className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-7 space-y-4">
                  <div className="flex items-center justify-between pb-2.5 border-b border-zinc-100 dark:border-zinc-800 text-[11px]">
                    <span className="font-medium text-blue-600 dark:text-blue-400">
                      译文 PDF · 第 3 / 15 页（原版排版回填）
                    </span>
                    <span className="font-mono text-zinc-400">zh-CN · 命中 5 术语</span>
                  </div>

                  <div className="space-y-1">
                    <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                      3.2 注意力机制
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      缩放点积注意力与多头注意力
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-[12.5px] leading-6 text-zinc-700 dark:text-zinc-300">
                    <p>
                      我们提出了一种全新的简洁网络架构——
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Transformer');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Transformer' ? 'term-highlight-active' : ''
                        }`}
                      >
                        {getTermDisplayZh('Transformer', 'Transformer')}
                      </span>
                      ，它完全基于注意力机制，彻底摒弃了循环结构与卷积操作。
                    </p>
                    <p>
                      在我们的
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Ablation Study');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Ablation Study' ? 'term-highlight-active' : ''
                        }`}
                      >
                        {getTermDisplayZh('Ablation Study', '消融实验')}
                      </span>
                      中，每个子层周围均采用
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Residual Connection');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Residual Connection' ? 'term-highlight-active' : ''
                        }`}
                      >
                        {getTermDisplayZh('Residual Connection', '残差连接')}
                      </span>
                      ，随后接入
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Layer Normalization');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Layer Normalization' ? 'term-highlight-active' : ''
                        }`}
                      >
                        {getTermDisplayZh('Layer Normalization', '层归一化')}
                      </span>
                      以提升训练
                      <span
                        onClick={() => {
                          const t = glossary.find((g) => g.en === 'Throughput');
                          if (t) handleSelectTerm(t);
                        }}
                        className={`term-highlight font-medium text-zinc-900 dark:text-zinc-100 ${
                          selectedTermEn === 'Throughput' ? 'term-highlight-active' : ''
                        }`}
                      >
                        {getTermDisplayZh('Throughput', '吞吐量')}
                      </span>
                      。
                    </p>
                  </div>

                  {/* Preserved Math Equation */}
                  <div className="py-3 px-4 rounded-lg bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/70 dark:border-zinc-700/60 text-center font-mono text-xs text-zinc-800 dark:text-zinc-200 flex items-center justify-center gap-2 flex-wrap">
                    <span>
                      Attention(Q, K, V) = softmax( QK<sup>T</sup> / √d<sub>k</sub> ) V (1)
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:text-blue-400 font-sans text-[10px]">
                      公式原位保留
                    </span>
                  </div>

                  {/* Preserved Diagram Block */}
                  <div className="rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 p-4 flex flex-col items-center gap-2">
                    <div className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                      缩放点积注意力（原图坐标保留）
                    </div>
                    <div className="flex flex-col items-center gap-1.5 text-[11px] font-mono">
                      <div className="px-4 py-1 rounded bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-500/30">
                        MatMul
                      </div>
                      <div className="text-zinc-400">↑</div>
                      <div className="px-4 py-1 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                        SoftMax
                      </div>
                      <div className="text-zinc-400">↑</div>
                      <div className="px-4 py-1 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                        Scale &amp; Mask (opt.)
                      </div>
                      <div className="text-zinc-400">↑</div>
                      <div className="flex gap-4 text-zinc-500 dark:text-zinc-400 pt-0.5">
                        <span>Q</span>
                        <span>K</span>
                        <span>V</span>
                      </div>
                    </div>
                  </div>
                </article>
              )}
            </div>
          )}
        </div>

        {/* Right Glossary Inspector Panel（可由顶部「术语栏」按钮随时展开或收起） */}
        {showTermInspector && (
          <aside className="w-[268px] shrink-0 border-l border-zinc-200/80 dark:border-zinc-800 bg-white/75 dark:bg-zinc-900/75 backdrop-blur-md flex flex-col">
            <div className="px-4 py-3 border-b border-zinc-200/80 dark:border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                <BookMarked className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>本页命中术语</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-zinc-400 font-mono">
                  {pageMatchedTerms.length} 项
                </span>
                <button
                  onClick={() => toggleTermInspector(false)}
                  title="收起术语栏"
                  className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                >
                  <PanelRightClose className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
            {pageMatchedTerms.map((term) => {
              const isSelected = activeTerm?.id === term.id;
              return (
                <div
                  key={term.id}
                  onClick={() => handleSelectTerm(term)}
                  className={`p-3 rounded-xl border transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-blue-50/70 dark:bg-blue-500/10 border-blue-400/70 dark:border-blue-500/50 shadow-sm'
                      : 'bg-white dark:bg-zinc-800/60 border-zinc-200/80 dark:border-zinc-700/60 hover:border-zinc-300 dark:hover:border-zinc-600'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold font-mono text-zinc-900 dark:text-zinc-100 truncate">
                      {term.en}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-700/80 text-zinc-500 dark:text-zinc-300 shrink-0">
                      {strategyLabel(term.strategy)}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                    → {term.strategy === 'keep_en' ? '保留英文' : term.zh}
                  </div>
                </div>
              );
            })}

            {/* Inline Editor for Selected Term */}
            {activeTerm && (
              <div className="mt-3 p-3 rounded-xl bg-zinc-50 dark:bg-zinc-800/90 border border-zinc-200 dark:border-zinc-700 space-y-2.5 text-xs">
                <div className="font-semibold text-zinc-800 dark:text-zinc-200">
                  快速调整：{activeTerm.en}
                </div>
                <select
                  value={editStrategy}
                  onChange={(e) => setEditStrategy(e.target.value as TermStrategy)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs"
                >
                  <option value="force">强制使用中文译名</option>
                  <option value="keep_en">不翻译（保留英文原文）</option>
                  <option value="first_en">首次附英文（中文（EN））</option>
                </select>
                {editStrategy !== 'keep_en' && (
                  <input
                    type="text"
                    value={editZh}
                    onChange={(e) => setEditZh(e.target.value)}
                    placeholder="输入目标中文译名"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs"
                  />
                )}
                <button
                  onClick={handleSaveTerm}
                  className="w-full py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium transition-colors"
                >
                  保存并刷新本页译文
                </button>
              </div>
            )}
          </div>

          {/* Bottom Quick Add Term */}
          <div className="p-3 border-t border-zinc-200/80 dark:border-zinc-800">
            {quickAddOpen ? (
              <form onSubmit={handleQuickAdd} className="space-y-2 text-xs">
                <input
                  type="text"
                  value={quickEn}
                  onChange={(e) => setQuickEn(e.target.value)}
                  placeholder="英文术语（如 LoRA）"
                  className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
                />
                <input
                  type="text"
                  value={quickZh}
                  onChange={(e) => setQuickZh(e.target.value)}
                  placeholder="译法（留空表示保留英文）"
                  className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
                />
                <div className="flex gap-1.5">
                  <button
                    type="submit"
                    className="flex-1 py-1.5 rounded-lg bg-blue-600 text-white font-medium"
                  >
                    确认添加
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickAddOpen(false)}
                    className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-zinc-500"
                  >
                    取消
                  </button>
                </div>
              </form>
            ) : (
              <button
                onClick={() => setQuickAddOpen(true)}
                className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>加入本地词库</span>
              </button>
            )}
          </div>
          </aside>
        )}
      </div>
    </div>
  );
};

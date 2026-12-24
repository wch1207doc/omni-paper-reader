/**
 * PaperAnalysisPanel.tsx — 论文结构化深度解析与 CCF 2026 等级评定视图
 *
 * 教学说明：
 * 本组件专门用于展示后端 `paper_analyzer.py` 生成的结构化精读报告，核心包含：
 * 1. 顶部 CCF 2026 权威评级档案卡片（醒目徽章 + 期刊/会议全称 + 出版类型 + 所属 CCF 类别 + 匹配来源）；
 * 2. 8 大精读板块（TL;DR、痛点、创新点、方法与公式拆解、实验结论、局限性与科研灵感、核心概念与延伸阅读）；
 * 3. 支持一键「重新生成解析」和「导出解析 (.md)」方便导入 Obsidian / Typora。
 */
import React from 'react';
import {
  AlertTriangle,
  Award,
  BookOpen,
  Code2,
  Download,
  FlaskConical,
  Lightbulb,
  Loader2,
  RefreshCw,
  Sigma,
  Sparkles,
  Target,
} from 'lucide-react';
import { PaperAnalysis } from '../types';

interface PaperAnalysisPanelProps {
  fileName: string;
  isDemo: boolean;
  analysisStatus?: 'none' | 'generating' | 'completed' | 'failed';
  analysis?: PaperAnalysis | null;
  onGenerateAnalysis: () => void;
  onExportMarkdown: () => void;
}

/** 根据 CCF 2026 评级返回高辨识度的颜色样式 */
export function getCcfBadgeStyle(rank?: string): string {
  if (!rank) {
    return 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700';
  }
  if (rank.includes('A')) {
    return 'bg-gradient-to-r from-amber-500 to-rose-500 text-white border-transparent shadow-sm';
  }
  if (rank.includes('B')) {
    return 'bg-blue-600 text-white border-transparent shadow-sm';
  }
  if (rank.includes('C')) {
    return 'bg-emerald-600 text-white border-transparent shadow-sm';
  }
  return 'bg-zinc-200/90 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700';
}

export const PaperAnalysisPanel: React.FC<PaperAnalysisPanelProps> = ({
  fileName,
  isDemo,
  analysisStatus,
  analysis,
  onGenerateAnalysis,
  onExportMarkdown,
}) => {
  // 1. 生成中状态
  if (analysisStatus === 'generating') {
    return (
      <div className="max-w-3xl mx-auto py-16 px-6">
        <div className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-sm p-10 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center">
            <Loader2 className="w-7 h-7 animate-spin" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              正在精读论文并核对 2026 CCF 官方目录...
            </h3>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              正在提取期刊/会议出处、匹配 681 条 CCF 2026 评级并拆解核心方法与公式，通常需要 10~20 秒
            </p>
          </div>
        </div>
      </div>
    );
  }

  // 2. 尚未生成或失败状态
  if (!analysis || analysisStatus === 'failed' || analysis.error) {
    return (
      <div className="max-w-3xl mx-auto py-16 px-6">
        <div className="rounded-2xl bg-white dark:bg-zinc-900 border border-dashed border-zinc-300 dark:border-zinc-700 p-10 text-center space-y-5">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center">
            <Sparkles className="w-7 h-7" />
          </div>
          <div className="space-y-2 max-w-lg mx-auto">
            <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {analysisStatus === 'failed' ? '论文解析生成失败' : '尚未生成本篇论文的精读解析'}
            </h3>
            <p className="text-sm text-zinc-500 dark:text-zinc-400 leading-6">
              {analysis?.error
                ? `错误原因：${analysis.error}`
                : isDemo
                  ? '请先导入或拖入一篇你自己的本地 PDF 文献，翻译时会自动生成 CCF 2026 等级评定与 8 维度精读报告。'
                  : `点击下方按钮即可为「${fileName}」生成结构化论文解析文档，并严格依据《2026 年 CCF 目录》评定期刊/会议等级。`}
            </p>
          </div>
          {!isDemo && (
            <button
              onClick={onGenerateAnalysis}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium shadow-sm transition-colors"
            >
              <Sparkles className="w-4 h-4" />
              <span>立即生成论文解析与 CCF 评级</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const ccf = analysis.ccfRating;

  // 3. 已完成：渲染精美的 CCF 2026 档案卡 + 8 维度精读卡片
  return (
    <div className="max-w-4xl mx-auto space-y-5 pb-10">
      {/* 顶部操作与 CCF 2026 评级档案卡 */}
      <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm overflow-hidden">
        <div className="px-6 py-5 border-b border-zinc-100 dark:border-zinc-800 flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2 min-w-0 flex-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${getCcfBadgeStyle(
                  ccf?.rank
                )}`}
              >
                <Award className="w-3.5 h-3.5" />
                {ccf?.rank || '未收录'}（2026 CCF）
              </span>
              {ccf?.venueType && (
                <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300">
                  {ccf.venueType}
                </span>
              )}
              {analysis.year && (
                <span className="px-2.5 py-1 rounded-full text-xs font-mono bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400">
                  {analysis.year}
                </span>
              )}
            </div>

            <h2 className="text-lg font-bold text-zinc-900 dark:text-zinc-100 leading-snug">
              {analysis.title || fileName}
            </h2>
            {analysis.authors && (
              <p className="text-sm text-zinc-500 dark:text-zinc-400">{analysis.authors}</p>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={onGenerateAnalysis}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-700 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              重新解析
            </button>
            <button
              onClick={onExportMarkdown}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              导出解析 (.md)
            </button>
          </div>
        </div>

        {/* 期刊/会议、类别、出版商与评定依据网格 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-zinc-100 dark:divide-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/30">
          <div className="p-4 space-y-1">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">期刊 / 会议名称</div>
            <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 break-words">
              {ccf?.venueName || analysis.detectedVenue || '未明确标注'}
            </div>
          </div>
          <div className="p-4 space-y-1">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">所属 CCF 类别</div>
            <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {ccf?.category || '未收录'}
            </div>
          </div>
          <div className="p-4 space-y-1">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">文献等级评定</div>
            <div className="text-sm font-bold text-blue-600 dark:text-blue-400">
              {ccf?.rank || '未收录'}
              {ccf?.publisher && ccf.publisher !== '—' ? ` · ${ccf.publisher}` : ''}
            </div>
          </div>
          <div className="p-4 space-y-1">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">评定依据</div>
            <div className="text-xs text-zinc-600 dark:text-zinc-300 leading-5">
              {ccf?.matchSource || '已核对 2026 CCF 目录'}
            </div>
          </div>
        </div>

        {analysis.codeUrl && (
          <div className="px-6 py-2.5 border-t border-zinc-100 dark:border-zinc-800 flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
            <Code2 className="w-3.5 h-3.5 text-blue-500" />
            <span>代码仓库：</span>
            <span className="font-mono text-blue-600 dark:text-blue-400 select-all">
              {analysis.codeUrl}
            </span>
          </div>
        )}
      </section>

      {/* 一句话速览（TL;DR） */}
      {analysis.tldr && (
        <section className="rounded-2xl bg-blue-500/10 dark:bg-blue-500/15 border border-blue-500/25 p-5 space-y-1.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-blue-700 dark:text-blue-300">
            <Sparkles className="w-4 h-4" />
            <span>一句话速览（TL;DR）</span>
          </div>
          <p className="text-sm text-zinc-800 dark:text-zinc-100 leading-7">{analysis.tldr}</p>
        </section>
      )}

      {/* 研究背景 + 核心创新点 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-5 space-y-2.5">
          <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            <Target className="w-4 h-4 text-rose-500" />
            <span>研究背景与核心痛点</span>
          </div>
          <p className="text-sm text-zinc-700 dark:text-zinc-300 leading-7 whitespace-pre-line">
            {analysis.motivation}
          </p>
        </section>

        <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-5 space-y-2.5">
          <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            <Lightbulb className="w-4 h-4 text-amber-500" />
            <span>核心创新点（Contributions）</span>
          </div>
          <ol className="space-y-2 text-sm text-zinc-700 dark:text-zinc-300 leading-6 list-decimal list-inside">
            {(analysis.contributions || []).map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ol>
        </section>
      </div>

      {/* 核心方法与公式拆解 */}
      <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-6 space-y-4">
        <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
          <BookOpen className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <span>核心方法与技术原理</span>
        </div>
        <p className="text-sm text-zinc-700 dark:text-zinc-300 leading-7 whitespace-pre-line">
          {analysis.methodology}
        </p>

        {analysis.keyFormulas && analysis.keyFormulas.length > 0 && (
          <div className="pt-2 space-y-3">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-zinc-800 dark:text-zinc-200">
              <Sigma className="w-4 h-4 text-purple-500" />
              <span>关键公式拆解</span>
            </div>
            <div className="space-y-2.5">
              {analysis.keyFormulas.map((item, idx) => (
                <div
                  key={idx}
                  className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/80 dark:border-zinc-700/70 space-y-1.5"
                >
                  <div className="font-mono text-sm text-zinc-900 dark:text-zinc-100 overflow-x-auto">
                    {item.formula}
                  </div>
                  <div className="text-sm text-zinc-600 dark:text-zinc-300 leading-6">
                    {item.explanation}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 实验设计与局限性 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-5 space-y-2.5">
          <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            <FlaskConical className="w-4 h-4 text-emerald-500" />
            <span>实验设计与核心结论</span>
          </div>
          <p className="text-sm text-zinc-700 dark:text-zinc-300 leading-7 whitespace-pre-line">
            {analysis.experiments}
          </p>
        </section>

        <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-5 space-y-2.5">
          <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            <AlertTriangle className="w-4 h-4 text-amber-500" />
            <span>局限性与可改进方向（科研灵感）</span>
          </div>
          <p className="text-sm text-zinc-700 dark:text-zinc-300 leading-7 whitespace-pre-line">
            {analysis.limitations}
          </p>
        </section>
      </div>

      {/* 核心概念与推荐延伸阅读 */}
      {((analysis.keyConcepts && analysis.keyConcepts.length > 0) ||
        (analysis.furtherReading && analysis.furtherReading.length > 0)) && (
        <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-6 space-y-4">
          <div className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            核心概念与推荐延伸阅读
          </div>
          {analysis.keyConcepts && analysis.keyConcepts.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {analysis.keyConcepts.map((c, idx) => (
                <div
                  key={idx}
                  className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200/80 dark:border-zinc-700/60 space-y-1"
                >
                  <div className="text-sm font-semibold font-mono text-zinc-900 dark:text-zinc-100">
                    {c.term}
                  </div>
                  <div className="text-xs text-zinc-600 dark:text-zinc-400 leading-5">
                    {c.desc}
                  </div>
                </div>
              ))}
            </div>
          )}

          {analysis.furtherReading && analysis.furtherReading.length > 0 && (
            <div className="pt-1 space-y-1.5">
              <div className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                值得追读的前置关键文献：
              </div>
              <ul className="space-y-1.5 text-sm text-zinc-600 dark:text-zinc-300 list-disc list-inside leading-6">
                {analysis.furtherReading.map((ref, idx) => (
                  <li key={idx}>{ref}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
};

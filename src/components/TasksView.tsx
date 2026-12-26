/**
 * TasksView.tsx — 统一翻译历史中心（PDF 文献历史 + 文本快译本地缓存）
 *
 * 教学说明：
 * 1. 把「PDF 文献历史」与「文本快译历史」统一收口在一个页面里，通过顶部标签页快速切换；
 * 2. 所有历史记录都直接持久化在本地 SQLite/MySQL（译文也缓存在本地），点击打开 0 耗时、0 API 花费，绝不重复翻译；
 * 3. 支持对任意 PDF 文献或文本快译记录进行「行内重命名（Inline Rename）」，例如把难记的 arXiv 编号或长命令改成直观标题；
 * 4. 顶部展示当前自动清理期限（如 30 天），一键直达「引擎设置 → 本地缓存与自动清理」自由调整保留时长。
 */
import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Award,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Coins,
  Cpu,
  FileText,
  FolderOpen,
  HardDrive,
  Languages,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { TextCacheItem, TranslationTask } from '../types';
import { getCcfBadgeStyle } from './PaperAnalysisPanel';

interface TasksViewProps {
  tasks: TranslationTask[];
  textHistory: TextCacheItem[];
  activeTaskId?: string;
  initialSubTab?: 'papers' | 'text';
  cacheRetentionDays: number;
  onImportPdf: () => void;
  onOpenTask: (task: TranslationTask) => void;
  onRenameTask: (taskId: string, title: string) => Promise<void>;
  onDeleteTask: (taskId: string) => void;
  onOpenTextItem: (item: TextCacheItem) => void;
  onRenameTextItem: (itemId: string, title: string) => Promise<void>;
  onDeleteTextItem: (itemId: string) => Promise<void>;
  onGoCacheSettings: () => void;
  onNotify: (msg: string) => void;
}

type StatusFilter = 'all' | 'completed' | 'active' | 'failed';

export const TasksView: React.FC<TasksViewProps> = ({
  tasks,
  textHistory,
  activeTaskId,
  initialSubTab = 'papers',
  cacheRetentionDays,
  onImportPdf,
  onOpenTask,
  onRenameTask,
  onDeleteTask,
  onOpenTextItem,
  onRenameTextItem,
  onDeleteTextItem,
  onGoCacheSettings,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<'papers' | 'text'>(initialSubTab);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // 行内重命名状态：记录当前正在编辑哪一条（PDF 任务或文本快译记录）
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState('');

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const startEditing = (id: string, currentTitle: string) => {
    setEditingId(id);
    setEditingValue(currentTitle);
  };

  const cancelEditing = () => {
    setEditingId(null);
    setEditingValue('');
  };

  const submitTaskRename = async (taskId: string) => {
    const trimmed = editingValue.trim();
    if (!trimmed) {
      onNotify('名称不能为空');
      return;
    }
    await onRenameTask(taskId, trimmed);
    cancelEditing();
  };

  const submitTextRename = async (itemId: string) => {
    await onRenameTextItem(itemId, editingValue.trim());
    cancelEditing();
  };

  const filteredTasks = tasks.filter((task) => {
    if (statusFilter === 'completed' && task.status !== 'completed') return false;
    if (
      statusFilter === 'active' &&
      task.status !== 'translating' &&
      task.status !== 'queued'
    ) {
      return false;
    }
    if (statusFilter === 'failed' && task.status !== 'failed') return false;

    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      task.fileName.toLowerCase().includes(q) ||
      task.domain.toLowerCase().includes(q) ||
      task.createdAt.toLowerCase().includes(q)
    );
  });

  const filteredTextHistory = textHistory.filter((item) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      (item.title || '').toLowerCase().includes(q) ||
      item.sourceText.toLowerCase().includes(q) ||
      item.translatedText.toLowerCase().includes(q) ||
      item.domain.toLowerCase().includes(q) ||
      item.createdAt.toLowerCase().includes(q)
    );
  });

  const renderStatusBadge = (status: TranslationTask['status'], progress: number) => {
    if (status === 'completed') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="w-3 h-3" />
          已完成
        </span>
      );
    }
    if (status === 'translating') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/15 text-blue-600 dark:text-blue-400">
          <Loader2 className="w-3 h-3 animate-spin" />
          翻译中 {progress}%
        </span>
      );
    }
    if (status === 'failed') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-500/15 text-red-600 dark:text-red-400">
          <AlertCircle className="w-3 h-3" />
          失败
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-200/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400">
        <Clock className="w-3 h-3" />
        排队中
      </span>
    );
  };

  const retentionLabel =
    cacheRetentionDays > 0 ? `缓存保留 ${cacheRetentionDays} 天` : '缓存永久保留';

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col app-canvas transition-colors duration-200">
      {/* 顶部栏：统一历史分类切换 + 自动清理策略入口 + 导入新文献 */}
      <header className="app-drag h-14 shrink-0 px-6 flex items-center justify-between gap-3 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-3">
          <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">翻译历史</h1>

          {/* PDF 文献 / 文本快译 一体化切换胶囊 */}
          <div className="app-no-drag inline-flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700/80">
            <button
              onClick={() => {
                setSubTab('papers');
                cancelEditing();
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                subTab === 'papers'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>PDF 文献</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                  subTab === 'papers'
                    ? 'bg-white/20 text-white'
                    : 'bg-zinc-200/80 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300'
                }`}
              >
                {tasks.length}
              </span>
            </button>

            <button
              onClick={() => {
                setSubTab('text');
                cancelEditing();
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                subTab === 'text'
                  ? 'bg-teal-600 text-white shadow-sm'
                  : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <Languages className="w-3.5 h-3.5" />
              <span>文本快译</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                  subTab === 'text'
                    ? 'bg-white/20 text-white'
                    : 'bg-zinc-200/80 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300'
                }`}
              >
                {textHistory.length}
              </span>
            </button>
          </div>
        </div>

        <div className="app-no-drag flex items-center gap-2">
          <button
            onClick={onGoCacheSettings}
            title="点击前往设置调整缓存自动删除周期或清理空间"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-600 dark:text-zinc-300 transition-colors"
          >
            <HardDrive className="w-3.5 h-3.5 text-emerald-500" />
            <span>{retentionLabel}</span>
          </button>

          <button
            onClick={onImportPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            导入新文献
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        {/* 搜索框 + 状态筛选 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-96">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                subTab === 'papers'
                  ? '按论文名称、领域或日期（如 2026-12-25）搜索...'
                  : '按自定义名称、命令内容、译文或日期搜索...'
              }
              className="w-full pl-8 pr-3 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            />
          </div>

          {subTab === 'papers' ? (
            <div className="flex items-center gap-1.5 text-xs">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'completed', label: '已完成' },
                  { id: 'active', label: '进行中' },
                  { id: 'failed', label: '失败' },
                ] as { id: StatusFilter; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  onClick={() => setStatusFilter(opt.id)}
                  className={`px-2.5 py-1 rounded-full font-medium transition-colors ${
                    statusFilter === opt.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="text-xs text-zinc-500 dark:text-zinc-400">
              点击任意记录直接从本地缓存秒开，不重新消耗 API；点铅笔图标可自由重命名
            </div>
          )}
        </div>

        {/* 列表区域：PDF 文献历史 或 文本快译历史 */}
        {subTab === 'papers' ? (
          filteredTasks.length === 0 ? (
            <div className="p-10 rounded-2xl bg-white dark:bg-zinc-900 border border-dashed border-zinc-300 dark:border-zinc-700 text-center text-xs text-zinc-500 dark:text-zinc-400">
              暂无匹配的 PDF 文献翻译历史记录
            </div>
          ) : (
            <div className="space-y-3">
              {filteredTasks.map((task) => {
                const isCurrent = activeTaskId === task.id;
                const isEditing = editingId === task.id;
                const hasLocalPdf = Boolean(task.outputMonoPath || task.outputDualPath);

                return (
                  <div
                    key={task.id}
                    className={`p-4 rounded-xl bg-white dark:bg-zinc-900 border shadow-sm space-y-3 transition-colors ${
                      isCurrent
                        ? 'border-blue-500/70 ring-1 ring-blue-500/20'
                        : 'border-zinc-200/90 dark:border-zinc-800'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          {isEditing ? (
                            <div className="flex items-center gap-1.5 flex-1 max-w-lg">
                              <input
                                autoFocus
                                type="text"
                                value={editingValue}
                                onChange={(e) => setEditingValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') submitTaskRename(task.id);
                                  if (e.key === 'Escape') cancelEditing();
                                }}
                                className="flex-1 px-2.5 py-1 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-blue-500 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none"
                              />
                              <button
                                onClick={() => submitTaskRename(task.id)}
                                title="保存名称"
                                className="p-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-500"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={cancelEditing}
                                title="取消"
                                className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <>
                              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                                {task.fileName}
                              </span>
                              <button
                                onClick={() => startEditing(task.id, task.fileName)}
                                title="重命名这篇文献记录"
                                className="p-1 rounded-md text-zinc-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}

                          {renderStatusBadge(task.status, task.progress)}
                          {task.status === 'completed' && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                hasLocalPdf
                                  ? 'bg-teal-500/15 text-teal-700 dark:text-teal-300'
                                  : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-500'
                              }`}
                            >
                              {hasLocalPdf ? '本地译文可秒开' : '译文已清理'}
                            </span>
                          )}
                          {task.analysis?.ccfRating?.rank && (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${getCcfBadgeStyle(
                                task.analysis.ccfRating.rank
                              )}`}
                            >
                              <Award className="w-3 h-3" />
                              {task.analysis.ccfRating.rank}
                            </span>
                          )}
                          {task.translateModel && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium font-mono bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                              <Cpu className="w-3 h-3" />
                              {task.translateModel}
                            </span>
                          )}
                          {isCurrent && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/15 text-blue-600 dark:text-blue-400">
                              当前打开
                            </span>
                          )}
                        </div>

                        <div className="text-xs text-zinc-500 dark:text-zinc-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="inline-flex items-center gap-1 font-mono text-zinc-600 dark:text-zinc-300">
                            <Calendar className="w-3 h-3 text-zinc-400" />
                            {task.createdAt}
                          </span>
                          <span>{task.pages} 页</span>
                          <span>词库：{task.domain}</span>
                          <span>命中 {task.matchedTerms} 处术语</span>
                          <span className="inline-flex items-center gap-1 font-mono text-amber-700 dark:text-amber-300 font-medium">
                            <Coins className="w-3 h-3" />
                            {(() => {
                              const tCost = Number(task.translateCostRmb || 0);
                              const aCost = Number(task.analysisCostRmb || 0);
                              const total = tCost + aCost;
                              if (total > 0) {
                                return aCost > 0
                                  ? `合计 ¥${total.toFixed(4)}（译 ¥${tCost.toFixed(4)} + 析 ¥${aCost.toFixed(4)}）`
                                  : `花费 ¥${tCost.toFixed(4)}`;
                              }
                              return `费用：${task.costEstimate || '待估算'}`;
                            })()}
                          </span>
                          {task.analysisModel && task.analysisModel !== task.translateModel && (
                            <span className="font-mono text-[11px] text-purple-600 dark:text-purple-400">
                              解析模型：{task.analysisModel}
                            </span>
                          )}
                          {task.duration && <span>耗时：{task.duration}</span>}
                        </div>

                        {task.status === 'failed' && task.errorMessage && (
                          <div className="text-xs text-red-500 dark:text-red-400">
                            错误：{task.errorMessage}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-xs shrink-0">
                        <button
                          onClick={() => onOpenTask(task)}
                          className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium transition-colors"
                        >
                          打开对照阅读
                        </button>
                        <button
                          onClick={() => {
                            const target =
                              task.outputDualPath || task.outputMonoPath || task.filePath;
                            if (target && window.scholarflow) {
                              window.scholarflow.revealPath(target);
                            } else {
                              onNotify('暂无可打开的本地文件路径');
                            }
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-700"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          Finder
                        </button>
                        <button
                          onClick={() => onDeleteTask(task.id)}
                          title="删除历史记录"
                          className="p-1.5 rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {task.status === 'translating' && (
                      <div className="space-y-1.5">
                        <div className="w-full h-2 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-blue-600 transition-all duration-300"
                            style={{ width: `${Math.max(8, task.progress)}%` }}
                          />
                        </div>
                        <div className="flex justify-between text-[11px] text-zinc-400 font-mono">
                          <span>{task.stage || `PDFMathTranslate + ${task.translateModel || 'AI 引擎'} 并发翻译中`}</span>
                          <span>{task.progress}%</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : filteredTextHistory.length === 0 ? (
          <div className="p-10 rounded-2xl bg-white dark:bg-zinc-900 border border-dashed border-zinc-300 dark:border-zinc-700 text-center text-xs text-zinc-500 dark:text-zinc-400">
            暂无本地文本快译历史记录（在左侧「文本快译」翻译后会自动保存到这里，方便随时免付费回看）
          </div>
        ) : (
          <div className="space-y-3">
            {filteredTextHistory.map((item) => {
              const firstLine =
                item.sourceText.split('\n').find((l) => l.trim())?.trim() || item.sourceText;
              const displayTitle = item.title?.trim() || firstLine.slice(0, 72);
              const isEditing = editingId === item.id;

              return (
                <div
                  key={item.id}
                  className="p-4 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2.5 hover:border-teal-500/40 transition-colors"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
                      {isEditing ? (
                        <div className="flex items-center gap-1.5 flex-1 max-w-lg">
                          <input
                            autoFocus
                            type="text"
                            value={editingValue}
                            placeholder="输入自定义标题，例如：git checkout 帮助文档"
                            onChange={(e) => setEditingValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') submitTextRename(item.id);
                              if (e.key === 'Escape') cancelEditing();
                            }}
                            className="flex-1 px-2.5 py-1 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-teal-500 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none"
                          />
                          <button
                            onClick={() => submitTextRename(item.id)}
                            title="保存标题"
                            className="p-1.5 rounded-lg bg-teal-600 text-white hover:bg-teal-500"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={cancelEditing}
                            title="取消"
                            className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                            {displayTitle}
                          </span>
                          <button
                            onClick={() => startEditing(item.id, item.title || displayTitle)}
                            title="重命名这条快译记录"
                            className="p-1 rounded-md text-zinc-400 hover:text-teal-600 dark:hover:text-teal-400 hover:bg-teal-500/10 transition-colors"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}

                      <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-teal-500/15 text-teal-700 dark:text-teal-300">
                        {item.direction === 'zh2en' ? '中 → 英' : '英 → 中'}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[11px] bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                        {item.domain}
                      </span>
                      {item.model && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium font-mono bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                          <Cpu className="w-3 h-3" />
                          {item.model}
                        </span>
                      )}
                      {typeof item.costRmb === 'number' && item.costRmb > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium font-mono bg-amber-500/15 text-amber-700 dark:text-amber-300">
                          <Coins className="w-3 h-3" />
                          ¥{item.costRmb < 0.01 ? item.costRmb.toFixed(4) : item.costRmb.toFixed(2)}
                        </span>
                      )}
                      {item.hitCount > 1 && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                          已缓存复用 {item.hitCount} 次
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-xs shrink-0">
                      <button
                        onClick={() => onOpenTextItem(item)}
                        className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-medium transition-colors"
                      >
                        打开查看（0花费）
                      </button>
                      <button
                        onClick={() => onDeleteTextItem(item.id)}
                        title="删除本地缓存记录"
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* 原文与译文双栏小预览 */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs font-mono">
                    <div className="p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-800/50 text-zinc-600 dark:text-zinc-400 line-clamp-2 whitespace-pre-wrap">
                      {item.sourceText}
                    </div>
                    <div className="p-2.5 rounded-lg bg-teal-500/5 border border-teal-500/15 text-zinc-800 dark:text-zinc-200 line-clamp-2 whitespace-pre-wrap">
                      {item.translatedText}
                    </div>
                  </div>

                  <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3" />
                      创建：{item.createdAt}
                    </span>
                    <span>最近使用：{item.lastUsedAt}</span>
                    <span>
                      {item.sourceText.length} 字符 · {item.sourceText.split('\n').length} 行
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * TasksView.tsx — 翻译历史与队列页面
 *
 * 教学说明：
 * 1. 每条历史文献都记录了完整的翻译日期（YYYY-MM-DD HH:MM），方便按日期快速回溯。
 * 2. 支持按文件名、领域或日期（如 "2026-12-19"）实时搜索过滤，并支持按状态筛选。
 * 3. 点击「打开对照阅读」会直接把原文 PDF 与译文 PDF 同步加载回工作台，无需重新导入文件。
 */
import React, { useState } from 'react';
import {
  AlertCircle,
  Award,
  Calendar,
  CheckCircle2,
  Clock,
  FolderOpen,
  Loader2,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { TranslationTask } from '../types';
import { getCcfBadgeStyle } from './PaperAnalysisPanel';

interface TasksViewProps {
  tasks: TranslationTask[];
  activeTaskId?: string;
  onImportPdf: () => void;
  onOpenTask: (task: TranslationTask) => void;
  onDeleteTask: (taskId: string) => void;
  onNotify: (msg: string) => void;
}

type StatusFilter = 'all' | 'completed' | 'active' | 'failed';

export const TasksView: React.FC<TasksViewProps> = ({
  tasks,
  activeTaskId,
  onImportPdf,
  onOpenTask,
  onDeleteTask,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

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

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col bg-[#f5f5f7] dark:bg-[#18181b]">
      {/* 顶部栏 */}
      <header className="app-drag h-12 shrink-0 px-6 flex items-center justify-between bg-white/80 dark:bg-zinc-900/80 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">翻译历史与队列</h1>
          <span className="text-xs text-zinc-400">共 {tasks.length} 篇记录</span>
        </div>
        <button
          onClick={onImportPdf}
          className="app-no-drag inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          导入新文献
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        {/* 搜索框 + 状态筛选 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="按论文名、领域或日期（如 2026-12-19）搜索..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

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
        </div>

        {/* 历史卡片列表 */}
        {filteredTasks.length === 0 ? (
          <div className="p-10 rounded-xl bg-white dark:bg-zinc-900 border border-dashed border-zinc-300 dark:border-zinc-700 text-center text-xs text-zinc-500 dark:text-zinc-400">
            暂无匹配的翻译历史记录
          </div>
        ) : (
          <div className="space-y-3">
            {filteredTasks.map((task) => {
              const isCurrent = activeTaskId === task.id;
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
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {task.fileName}
                        </span>
                        {renderStatusBadge(task.status, task.progress)}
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
                        <span>费用：{task.costEstimate}</span>
                        {task.duration && <span>耗时：{task.duration}</span>}
                      </div>

                      {task.status === 'failed' && task.errorMessage && (
                        <div className="text-xs text-red-500 dark:text-red-400">
                          错误：{task.errorMessage}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                      <button
                        onClick={() => onOpenTask(task)}
                        className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium transition-colors"
                      >
                        打开对照阅读
                      </button>
                      <button
                        onClick={() => {
                          const target = task.outputDualPath || task.outputMonoPath || task.filePath;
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
                        <span>{task.stage || 'PDFMathTranslate + DeepSeek 并发翻译中'}</span>
                        <span>{task.progress}%</span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * CostsView.tsx — DeepSeek API 费用统计、每日账单与单篇明细页面
 *
 * 教学说明：
 * 从左侧边栏点击「费用统计」进入（与「引擎设置」同级，不常驻占用侧边栏空间）。
 * 页面包含三大模块：
 * 1. 顶部 4 张汇总卡片：DeepSeek 真实账户余额（支持一键刷新）、累计总花费、文献翻译花费、论文解析花费；
 * 2. 每日花费统计（柱状对比条）：按 YYYY-MM-DD 聚合每天的翻译花费 + 解析花费，点击任意一天可联动筛选下方明细；
 * 3. 单篇文献花费明细表：精确记录每篇文章的日期、翻译花费、解析花费、Token 消耗与合计，支持一键导出 CSV 账单。
 */
import React, { useState } from 'react';
import {
  Calendar,
  Coins,
  Download,
  FileText,
  RefreshCw,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import { CostSummary, TranslationTask } from '../types';

interface CostsViewProps {
  costSummary: CostSummary;
  deepseekBalance: string | null;
  deepseekCurrency: string;
  tasks: TranslationTask[];
  onRefreshBalance: () => Promise<void>;
  onOpenTask: (task: TranslationTask) => void;
}

export const CostsView: React.FC<CostsViewProps> = ({
  costSummary,
  deepseekBalance,
  deepseekCurrency,
  tasks,
  onRefreshBalance,
  onOpenTask,
}) => {
  const [refreshing, setRefreshing] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshBalance();
    } finally {
      setRefreshing(false);
    }
  };

  const dailyStats = costSummary.dailyStats || [];
  const maxDailyCost = Math.max(0.01, ...dailyStats.map((d) => d.totalCostRmb));

  // 如果用户在「每日花费统计」里选中了某一天，下方单篇明细表自动联动只看那天的论文
  const visibleTasks = selectedDate
    ? tasks.filter((t) => (t.createdAt || '').startsWith(selectedDate))
    : tasks;

  const currencySymbol = deepseekCurrency === 'USD' ? '$' : '¥';

  const handleExportCsv = () => {
    const header = '日期时间,文献名称,CCF 2026 等级,翻译花费(元),解析花费(元),合计(元),解析Token\n';
    const rows = visibleTasks
      .map((t) => {
        const tCost = Number(t.translateCostRmb || 0);
        const aCost = Number(t.analysisCostRmb || 0);
        const tokens = Number(t.analysisInputTokens || 0) + Number(t.analysisOutputTokens || 0);
        const ccf = t.analysis?.ccfRating?.rank || '—';
        const safeName = `"${(t.fileName || '').replace(/"/g, '""')}"`;
        return `${t.createdAt},${safeName},${ccf},${tCost.toFixed(4)},${aCost.toFixed(4)},${(
          tCost + aCost
        ).toFixed(4)},${tokens}`;
      })
      .join('\n');
    const blob = new Blob(['\uFEFF' + header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `文献翻译助手_费用账单_${selectedDate || '全部'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col bg-[#f5f5f7] dark:bg-[#18181b]">
      {/* 顶部标题栏 */}
      <header className="app-drag h-14 shrink-0 px-6 flex items-center justify-between bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-2.5">
          <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            API 费用统计与账单明细
          </h1>
          <span className="text-xs text-zinc-400">按天统计 · 单篇可查</span>
        </div>
        <div className="app-no-drag flex items-center gap-2">
          <button
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-700 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出 CSV 账单</span>
          </button>
          <button
            disabled={refreshing}
            onClick={handleRefresh}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? '同步中...' : '刷新 DeepSeek 余额'}</span>
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-5xl mx-auto space-y-6">
          {/* 1. 顶部 4 张汇总 KPI 卡片 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>DeepSeek 真实余额</span>
                <Wallet className="w-4 h-4 text-emerald-500" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                {deepseekBalance !== null ? `${currencySymbol}${deepseekBalance}` : '未获取'}
              </div>
              <div className="text-xs text-zinc-400">同步自 DeepSeek 官方账户接口</div>
            </div>

            <div className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>本软件累计花费</span>
                <Coins className="w-4 h-4 text-amber-500" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                ¥{costSummary.totalCostRmb.toFixed(2)}
              </div>
              <div className="text-xs text-zinc-400">
                今日新增：<span className="font-mono">¥{costSummary.todayCostRmb.toFixed(2)}</span>
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>文献翻译花费</span>
                <FileText className="w-4 h-4 text-blue-500" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                ¥{costSummary.translateCostRmb.toFixed(2)}
              </div>
              <div className="text-xs text-zinc-400">共完成 {costSummary.translatedCount} 篇</div>
            </div>

            <div className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>论文解析花费</span>
                <Sparkles className="w-4 h-4 text-purple-500" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                ¥{costSummary.analysisCostRmb.toFixed(2)}
              </div>
              <div className="text-xs text-zinc-400">
                共解析 {costSummary.analyzedCount} 篇
                {costSummary.analysisTokens > 0
                  ? ` · ${(costSummary.analysisTokens / 1000).toFixed(1)}k Token`
                  : ''}
              </div>
            </div>
          </div>

          {/* 2. 每日花费统计（点击任意日期可筛选下方单篇明细） */}
          <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  每日花费统计
                </h2>
                <span className="text-xs text-zinc-400">（点击某一天可筛选下方对应论文）</span>
              </div>

              <div className="flex items-center gap-4 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-blue-500" />
                  文献翻译
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-purple-500" />
                  论文解析
                </span>
              </div>
            </div>

            {dailyStats.length === 0 ? (
              <div className="py-6 text-center text-sm text-zinc-400">暂无按日花费数据</div>
            ) : (
              <div className="space-y-2.5">
                {dailyStats.map((day) => {
                  const isSelected = selectedDate === day.date;
                  const transPct = Math.max(
                    day.translateCostRmb > 0 ? 4 : 0,
                    (day.translateCostRmb / maxDailyCost) * 100
                  );
                  const anaPct = Math.max(
                    day.analysisCostRmb > 0 ? 3 : 0,
                    (day.analysisCostRmb / maxDailyCost) * 100
                  );

                  return (
                    <button
                      key={day.date}
                      onClick={() => setSelectedDate(isSelected ? null : day.date)}
                      className={`w-full text-left p-3 rounded-xl border transition-all flex flex-col sm:flex-row sm:items-center gap-3 ${
                        isSelected
                          ? 'bg-blue-500/10 border-blue-500/60 ring-1 ring-blue-500/20'
                          : 'bg-zinc-50/70 dark:bg-zinc-800/40 border-zinc-200/70 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700'
                      }`}
                    >
                      <div className="w-28 shrink-0 font-mono text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                        {day.date}
                      </div>

                      {/* 堆叠进度条：蓝色为翻译，紫色为解析 */}
                      <div className="flex-1 h-3 rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden flex">
                        {day.translateCostRmb > 0 && (
                          <div
                            className="h-full bg-blue-500 transition-all"
                            style={{ width: `${Math.min(100, transPct)}%` }}
                          />
                        )}
                        {day.analysisCostRmb > 0 && (
                          <div
                            className="h-full bg-purple-500 transition-all"
                            style={{ width: `${Math.min(100 - transPct, anaPct)}%` }}
                          />
                        )}
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-4 text-xs shrink-0">
                        <span className="text-zinc-500 dark:text-zinc-400">
                          {day.paperCount} 篇
                        </span>
                        <span className="font-mono text-zinc-500 dark:text-zinc-400">
                          译 ¥{day.translateCostRmb.toFixed(2)} / 析 ¥{day.analysisCostRmb.toFixed(2)}
                        </span>
                        <span className="w-16 text-right font-mono font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                          ¥{day.totalCostRmb.toFixed(2)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* 3. 单篇文献花费明细表 */}
          <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  单篇文献花费明细
                  {selectedDate && (
                    <span className="ml-2 text-xs font-mono font-normal text-blue-600 dark:text-blue-400">
                      （仅显示 {selectedDate}）
                    </span>
                  )}
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  注：CCF 2026 等级评定为纯本地计算，不产生 API 费用；实际扣费以 DeepSeek 账户余额为准。
                </p>
              </div>
              {selectedDate && (
                <button
                  onClick={() => setSelectedDate(null)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                >
                  <X className="w-3 h-3" />
                  查看全部日期
                </button>
              )}
            </div>

            {visibleTasks.length === 0 ? (
              <div className="p-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
                暂无匹配的文献花费记录
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-zinc-50 dark:bg-zinc-800/70 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">
                    <tr>
                      <th className="px-5 py-3 font-medium">文献名称</th>
                      <th className="px-4 py-3 font-medium">日期时间</th>
                      <th className="px-4 py-3 font-medium text-right">翻译花费</th>
                      <th className="px-4 py-3 font-medium text-right">解析花费</th>
                      <th className="px-4 py-3 font-medium text-right">解析 Token</th>
                      <th className="px-4 py-3 font-medium text-right">单篇合计</th>
                      <th className="px-5 py-3 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                    {visibleTasks.map((task) => {
                      const tCost = Number(task.translateCostRmb || 0);
                      const aCost = Number(task.analysisCostRmb || 0);
                      const tokens =
                        Number(task.analysisInputTokens || 0) +
                        Number(task.analysisOutputTokens || 0);
                      const sum = tCost + aCost;
                      return (
                        <tr
                          key={task.id}
                          className="hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                        >
                          <td className="px-5 py-3.5 font-medium text-zinc-900 dark:text-zinc-100 max-w-xs truncate">
                            {task.fileName}
                          </td>
                          <td className="px-4 py-3.5 font-mono text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                            {task.createdAt}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono tabular-nums text-blue-600 dark:text-blue-400">
                            ¥{tCost.toFixed(2)}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono tabular-nums text-purple-600 dark:text-purple-400">
                            {task.analysisStatus === 'completed' ? `¥${aCost.toFixed(2)}` : '—'}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono text-xs text-zinc-500 dark:text-zinc-400">
                            {tokens > 0 ? tokens.toLocaleString() : '—'}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                            ¥{sum.toFixed(2)}
                          </td>
                          <td className="px-5 py-3.5 text-right">
                            <button
                              onClick={() => onOpenTask(task)}
                              className="text-xs text-blue-600 dark:text-blue-400 hover:underline font-medium"
                            >
                              查看文献
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};

/**
 * CostsView.tsx — DeepSeek API 费用统计、每日账单与单篇/文本快译明细页面
 *
 * 教学说明：
 * 从左侧边栏点击「费用统计」进入（与「引擎设置」同级，不常驻占用侧边栏空间）。
 * 页面包含三大模块：
 * 1. 顶部 5 张汇总卡片：DeepSeek 真实账户余额（支持一键刷新）、累计总花费、文献翻译花费、论文解析花费、文本快译花费；
 * 2. 每日花费统计（三色堆叠柱状条）：按 YYYY-MM-DD 聚合每天的文献翻译 + 论文解析 + 文本快译花费，点击任意一天可联动筛选下方明细；
 * 3. 明细表（支持切换「单篇文献明细 / 文本快译明细」）：精确记录每篇论文和每次文本快译的时间、Token 与花费，支持一键导出完整 CSV 账单。
 */
import React, { useState } from 'react';
import {
  Calendar,
  Coins,
  Download,
  FileText,
  Languages,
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

/**
 * 智能格式化人民币金额：
 * 文本快译单次通常只需 ¥0.0005 ~ ¥0.002，直接保留 2 位会误显示成 ¥0.00；
 * 因此小于 1 分钱（且大于 0）时自动保留 4 位小数，大额保持清晰简洁的 2 位小数。
 */
function formatRmb(value: number): string {
  const num = Number(value || 0);
  if (num <= 0) return '¥0.00';
  if (num < 0.01) return `¥${num.toFixed(4)}`;
  return `¥${num.toFixed(2)}`;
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
  const [detailTab, setDetailTab] = useState<'papers' | 'text'>('papers');

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshBalance();
    } finally {
      setRefreshing(false);
    }
  };

  const dailyStats = costSummary.dailyStats || [];
  const textLogs = costSummary.textLogs || [];
  const maxDailyCost = Math.max(0.001, ...dailyStats.map((d) => d.totalCostRmb));

  // 如果用户在「每日花费统计」里选中了某一天，下方「单篇文献」与「文本快译」明细表同步联动筛选
  const visibleTasks = selectedDate
    ? tasks.filter((t) => (t.createdAt || '').startsWith(selectedDate))
    : tasks;

  const visibleTextLogs = selectedDate
    ? textLogs.filter((l) => (l.createdAt || '').startsWith(selectedDate))
    : textLogs;

  const currencySymbol = deepseekCurrency === 'USD' ? '$' : '¥';

  const handleExportCsv = () => {
    const header =
      '类型,日期时间,文献名称或文本摘要,调用模型,CCF/领域,翻译花费(元),解析花费(元),快译花费(元),合计(元),Token消耗\n';

    const paperRows = visibleTasks.map((t) => {
      const tCost = Number(t.translateCostRmb || 0);
      const aCost = Number(t.analysisCostRmb || 0);
      const tokens = Number(t.analysisInputTokens || 0) + Number(t.analysisOutputTokens || 0);
      const ccf = t.analysis?.ccfRating?.rank || t.domain || '—';
      const safeName = `"${(t.fileName || '').replace(/"/g, '""')}"`;
      const safeModel = `"${(t.translateModel || 'DeepSeek · deepseek-chat').replace(/"/g, '""')}"`;
      return `PDF文献,${t.createdAt},${safeName},${safeModel},${ccf},${tCost.toFixed(4)},${aCost.toFixed(
        4
      )},0.0000,${(tCost + aCost).toFixed(4)},${tokens}`;
    });

    const textRows = visibleTextLogs.map((l) => {
      const qCost = Number(l.costRmb || 0);
      const tokens = Number(l.inputTokens || 0) + Number(l.outputTokens || 0);
      const safePreview = `"${(l.sourcePreview || '').replace(/"/g, '""')}"`;
      const safeModel = `"${(l.model || 'deepseek-chat').replace(/"/g, '""')}"`;
      return `文本快译,${l.createdAt},${safePreview},${safeModel},${l.domain},0.0000,0.0000,${qCost.toFixed(
        5
      )},${qCost.toFixed(5)},${tokens}`;
    });

    const rows = [...paperRows, ...textRows].join('\n');
    const blob = new Blob(['\uFEFF' + header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `全能文献阅读工具_费用账单_${selectedDate || '全部'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col app-canvas transition-colors duration-200">
      {/* 顶部标题栏 */}
      <header className="app-drag h-14 shrink-0 px-6 flex items-center justify-between bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-2.5">
          <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            API 费用统计与账单明细
          </h1>
          <span className="text-xs text-zinc-400">按天统计 · 文献与文本快译全覆盖</span>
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
        <div className="max-w-6xl mx-auto space-y-6">
          {/* 1. 顶部 5 张汇总 KPI 卡片 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
            <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>DeepSeek 真实余额</span>
                <Wallet className="w-4 h-4 text-emerald-500" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                {deepseekBalance !== null ? `${currencySymbol}${deepseekBalance}` : '未获取'}
              </div>
              <div className="text-xs text-zinc-400">同步自 DeepSeek 官方接口</div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>本软件累计花费</span>
                <Coins className="w-4 h-4 text-amber-500" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatRmb(costSummary.totalCostRmb)}
              </div>
              <div className="text-xs text-zinc-400">
                今日新增：<span className="font-mono">{formatRmb(costSummary.todayCostRmb)}</span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>文献翻译花费</span>
                <FileText className="w-4 h-4 text-blue-500" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatRmb(costSummary.translateCostRmb)}
              </div>
              <div className="text-xs text-zinc-400">共完成 {costSummary.translatedCount} 篇</div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>论文解析花费</span>
                <Sparkles className="w-4 h-4 text-purple-500" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatRmb(costSummary.analysisCostRmb)}
              </div>
              <div className="text-xs text-zinc-400">
                共解析 {costSummary.analyzedCount} 篇
                {costSummary.analysisTokens > 0
                  ? ` · ${(costSummary.analysisTokens / 1000).toFixed(1)}k Token`
                  : ''}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>文本快译花费</span>
                <Languages className="w-4 h-4 text-teal-500" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-teal-600 dark:text-teal-400">
                {formatRmb(costSummary.textTranslateCostRmb || 0)}
              </div>
              <div className="text-xs text-zinc-400">
                共快译 {costSummary.textTranslateCount || 0} 次
                {(costSummary.textTranslateTokens || 0) > 0
                  ? ` · ${((costSummary.textTranslateTokens || 0) / 1000).toFixed(1)}k Token`
                  : ''}
              </div>
            </div>
          </div>

          {/* 2. 每日花费统计（点击任意日期可联动筛选下方两张明细表） */}
          <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  每日花费统计
                </h2>
                <span className="text-xs text-zinc-400">（点击某一天可筛选下方对应明细）</span>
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
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-teal-500" />
                  文本快译
                </span>
              </div>
            </div>

            {dailyStats.length === 0 ? (
              <div className="py-6 text-center text-sm text-zinc-400">暂无按日花费数据</div>
            ) : (
              <div className="space-y-2.5">
                {dailyStats.map((day) => {
                  const isSelected = selectedDate === day.date;
                  const tVal = Number(day.translateCostRmb || 0);
                  const aVal = Number(day.analysisCostRmb || 0);
                  const qVal = Number(day.textTranslateCostRmb || 0);

                  const transPct = Math.max(tVal > 0 ? 3 : 0, (tVal / maxDailyCost) * 100);
                  const anaPct = Math.max(aVal > 0 ? 3 : 0, (aVal / maxDailyCost) * 100);
                  const textPct = Math.max(qVal > 0 ? 3 : 0, (qVal / maxDailyCost) * 100);

                  // 如果三段最小保底相加超出 100%，按比例归一化防止溢出容器
                  const sumPct = transPct + anaPct + textPct;
                  const scale = sumPct > 100 ? 100 / sumPct : 1;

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
                      <div className="w-24 shrink-0 font-mono text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                        {day.date}
                      </div>

                      {/* 三色堆叠进度条：蓝色文献翻译、紫色论文解析、青色文本快译 */}
                      <div className="flex-1 h-3 rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden flex">
                        {tVal > 0 && (
                          <div
                            className="h-full bg-blue-500 transition-all"
                            style={{ width: `${transPct * scale}%` }}
                          />
                        )}
                        {aVal > 0 && (
                          <div
                            className="h-full bg-purple-500 transition-all"
                            style={{ width: `${anaPct * scale}%` }}
                          />
                        )}
                        {qVal > 0 && (
                          <div
                            className="h-full bg-teal-500 transition-all"
                            style={{ width: `${textPct * scale}%` }}
                          />
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 text-xs shrink-0">
                        <span className="text-zinc-500 dark:text-zinc-400">
                          {day.paperCount > 0 ? `${day.paperCount} 篇` : ''}
                          {day.paperCount > 0 && (day.textTranslateCount || 0) > 0 ? ' · ' : ''}
                          {(day.textTranslateCount || 0) > 0 ? `${day.textTranslateCount} 次快译` : ''}
                          {day.paperCount === 0 && (day.textTranslateCount || 0) === 0 ? '0 条' : ''}
                        </span>
                        <span className="font-mono text-zinc-500 dark:text-zinc-400">
                          译 {formatRmb(tVal)} / 析 {formatRmb(aVal)} / 快 {formatRmb(qVal)}
                        </span>
                        <span className="w-20 text-right font-mono font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                          {formatRmb(day.totalCostRmb)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* 3. 明细表区域（切换「单篇文献花费明细」与「文本快译花费明细」） */}
          <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                {/* 明细类型切换胶囊 */}
                <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700/80">
                  <button
                    onClick={() => setDetailTab('papers')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                      detailTab === 'papers'
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>单篇文献明细</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-mono ${
                        detailTab === 'papers'
                          ? 'bg-white/20 text-white'
                          : 'bg-zinc-200/80 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300'
                      }`}
                    >
                      {visibleTasks.length}
                    </span>
                  </button>

                  <button
                    onClick={() => setDetailTab('text')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                      detailTab === 'text'
                        ? 'bg-teal-600 text-white shadow-sm'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white'
                    }`}
                  >
                    <Languages className="w-3.5 h-3.5" />
                    <span>文本快译明细</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-mono ${
                        detailTab === 'text'
                          ? 'bg-white/20 text-white'
                          : 'bg-zinc-200/80 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300'
                      }`}
                    >
                      {visibleTextLogs.length}
                    </span>
                  </button>
                </div>

                {selectedDate && (
                  <span className="text-xs font-mono text-blue-600 dark:text-blue-400">
                    （仅显示 {selectedDate}）
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3">
                <p className="text-xs text-zinc-500 dark:text-zinc-400 hidden md:block">
                  注：CCF 2026 等级评定为纯本地计算，不产生 API 费用。
                </p>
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
            </div>

            {detailTab === 'papers' ? (
              visibleTasks.length === 0 ? (
                <div className="p-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
                  暂无匹配的文献花费记录
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-zinc-50 dark:bg-zinc-800/70 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">
                      <tr>
                        <th className="px-5 py-3 font-medium">文献名称</th>
                        <th className="px-4 py-3 font-medium">调用模型</th>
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
                            <td className="px-4 py-3.5 whitespace-nowrap">
                              <div className="flex flex-col gap-0.5">
                                <span className="inline-flex w-fit items-center px-2 py-0.5 rounded-md bg-blue-500/15 text-blue-700 dark:text-blue-300 font-mono text-[11px]">
                                  {task.translateModel || 'DeepSeek · deepseek-chat'}
                                </span>
                                {task.analysisModel &&
                                  task.analysisModel !== task.translateModel && (
                                    <span className="inline-flex w-fit items-center px-2 py-0.5 rounded-md bg-purple-500/15 text-purple-700 dark:text-purple-300 font-mono text-[10px]">
                                      解析：{task.analysisModel}
                                    </span>
                                  )}
                              </div>
                            </td>
                            <td className="px-4 py-3.5 font-mono text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                              {task.createdAt}
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono tabular-nums text-blue-600 dark:text-blue-400">
                              {formatRmb(tCost)}
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono tabular-nums text-purple-600 dark:text-purple-400">
                              {task.analysisStatus === 'completed' ? formatRmb(aCost) : '—'}
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono text-xs text-zinc-500 dark:text-zinc-400">
                              {tokens > 0 ? tokens.toLocaleString() : '—'}
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                              {formatRmb(sum)}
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
              )
            ) : visibleTextLogs.length === 0 ? (
              <div className="p-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
                暂无匹配的文本快译花费记录（在左侧「文本快译」粘贴翻译后会自动记账）
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-zinc-50 dark:bg-zinc-800/70 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">
                    <tr>
                      <th className="px-5 py-3 font-medium">文本内容摘要</th>
                      <th className="px-4 py-3 font-medium">调用模型</th>
                      <th className="px-4 py-3 font-medium">方向 / 词库</th>
                      <th className="px-4 py-3 font-medium">日期时间</th>
                      <th className="px-4 py-3 font-medium text-right">字符数</th>
                      <th className="px-4 py-3 font-medium text-right">Token（入/出）</th>
                      <th className="px-5 py-3 font-medium text-right">本次花费</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                    {visibleTextLogs.map((log) => (
                      <tr
                        key={log.id}
                        className="hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                      >
                        <td
                          className="px-5 py-3.5 font-medium text-zinc-900 dark:text-zinc-100 max-w-md truncate"
                          title={log.sourcePreview}
                        >
                          {log.sourcePreview}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-teal-500/15 text-teal-700 dark:text-teal-300 font-mono text-[11px]">
                            {log.model || 'deepseek-chat'}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 text-xs">
                            <span className="px-1.5 py-0.5 rounded bg-teal-500/15 text-teal-700 dark:text-teal-300 font-medium">
                              {log.direction === 'zh2en' ? '中→英' : '英→中'}
                            </span>
                            <span className="text-zinc-500 dark:text-zinc-400">{log.domain}</span>
                          </span>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                          {log.createdAt}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs text-zinc-500 dark:text-zinc-400">
                          {log.charCount.toLocaleString()}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                          {log.inputTokens.toLocaleString()} / {log.outputTokens.toLocaleString()}
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono tabular-nums font-semibold text-teal-600 dark:text-teal-400">
                          {formatRmb(log.costRmb)}
                        </td>
                      </tr>
                    ))}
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

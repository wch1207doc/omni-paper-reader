/**
 * GlossaryView.tsx — 本地计算机术语库管理页面
 *
 * 教学说明：
 * 1. 对应「三层词库」设计：同时展示全局基础词库与单篇论文自动抽取的专有名词（带来源标签）。
 * 2. 列表筛选采用「派生状态 (Derived State)」技巧：不单独存一个 filteredList 状态，
 *    而是在渲染时直接由 glossary + search + activeDomain 计算出来，避免状态不同步的 Bug。
 */
import React, { useRef, useState } from 'react';
import { Download, FileSpreadsheet, Plus, Search, Sparkles, Trash2, Upload } from 'lucide-react';
import { GlossaryDomain, GlossaryTerm, TermStrategy } from '../types';

interface GlossaryViewProps {
  glossary: GlossaryTerm[];
  onAddTerm: (term: Omit<GlossaryTerm, 'id'>) => void;
  onDeleteTerm: (id: string) => void;
  onImportGlossaryFile: (file: File) => Promise<void>;
  onNotify: (msg: string) => void;
}

const BASE_DOMAINS: string[] = [
  'ALL',
  '通用 CS',
  'NLP & LLM',
  'CV',
  'Systems',
  'Security',
  '金融科技',
  '密码学与隐私',
];

export const GlossaryView: React.FC<GlossaryViewProps> = ({
  glossary,
  onAddTerm,
  onDeleteTerm,
  onImportGlossaryFile,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [activeDomain, setActiveDomain] = useState<string>('ALL');
  const [showAdd, setShowAdd] = useState(false);

  // 动态合并基础领域与批量导入带进来的新领域，避免导入自定义领域后筛选不到
  const domainList = Array.from(
    new Set([...BASE_DOMAINS, ...glossary.map((g) => g.domain).filter(Boolean)])
  );
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [en, setEn] = useState('');
  const [zh, setZh] = useState('');
  const [strategy, setStrategy] = useState<TermStrategy>('force');
  const [domain, setDomain] = useState<GlossaryDomain>('NLP & LLM');

  const filtered = glossary.filter((item) => {
    const matchDomain = activeDomain === 'ALL' || item.domain === activeDomain;
    const q = search.trim().toLowerCase();
    const matchQ =
      !q || item.en.toLowerCase().includes(q) || item.zh.toLowerCase().includes(q);
    return matchDomain && matchQ;
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!en.trim()) return;
    onAddTerm({
      en: en.trim(),
      zh: strategy === 'keep_en' ? en.trim() : zh.trim() || en.trim(),
      strategy,
      domain,
      source: 'global',
    });
    setEn('');
    setZh('');
    setShowAdd(false);
    onNotify(`已添加术语「${en.trim()}」`);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(glossary, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'scholarflow_cs_glossary.json';
    a.click();
    URL.revokeObjectURL(url);
    onNotify('已导出本地词库 JSON 文件');
  };

  // 生成带 UTF-8 BOM 的 CSV 模板，macOS / Windows Excel 双击打开不会乱码
  const handleDownloadCsvTemplate = () => {
    const csvContent =
      '\uFEFF英文术语,中文译法,翻译策略,领域,备注\n' +
      'Differential Privacy,差分隐私,强制译名,Security,高频核心术语\n' +
      'Federated Learning,联邦学习,强制译名,通用 CS,\n' +
      'DP-SGD,,保留英文,Security,译法留空自动识别为不翻译白名单\n' +
      'Zero-shot,零样本,首次附英文,NLP & LLM,首次出现附英文原文\n';
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'scholarflow_词库导入模板.csv';
    a.click();
    URL.revokeObjectURL(url);
    onNotify('已下载 CSV 导入模板（可用 Excel / Numbers 直接编辑后批量导入）');
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // 清空 input 值，保证同一文件修改后可重复触发 onChange
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      await onImportGlossaryFile(file);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col app-canvas transition-colors duration-200">
      {/* Header */}
      <header className="app-drag h-12 shrink-0 px-6 flex items-center justify-between bg-white/80 dark:bg-zinc-900/80 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">本地计算机术语库</h1>
          <span className="text-xs text-zinc-400">共 {glossary.length} 条规则</span>
        </div>
        <div className="app-no-drag flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.xlsx,.xlsm,.json"
            onChange={handleFileSelected}
            className="hidden"
          />
          <button
            onClick={handleDownloadCsvTemplate}
            title="下载可直接用 Excel 编辑的 CSV 词库模板"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-700"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            CSV 模板
          </button>
          <button
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-700 disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" />
            {importing ? '导入中...' : '批量导入'}
          </button>
          <button
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-700"
          >
            <Download className="w-3.5 h-3.5" />
            导出 JSON
          </button>
          <button
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" />
            新增术语
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        {/* Add Term Panel */}
        {showAdd && (
          <form
            onSubmit={handleSubmit}
            className="p-4 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-sm grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs"
          >
            <input
              type="text"
              value={en}
              onChange={(e) => setEn(e.target.value)}
              placeholder="英文术语，如 Backbone"
              className="px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
            />
            <input
              type="text"
              value={zh}
              disabled={strategy === 'keep_en'}
              onChange={(e) => setZh(e.target.value)}
              placeholder={strategy === 'keep_en' ? '保留英文原文' : '中文译法，如 主干网络'}
              className="px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 disabled:opacity-50"
            />
            <select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as TermStrategy)}
              className="px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
            >
              <option value="force">强制中文译名</option>
              <option value="keep_en">不翻译白名单</option>
              <option value="first_en">首次附英文</option>
            </select>
            <select
              value={domain}
              onChange={(e) => setDomain(e.target.value as GlossaryDomain)}
              className="px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
            >
              <option value="通用 CS">通用 CS</option>
              <option value="NLP & LLM">NLP & LLM</option>
              <option value="CV">CV</option>
              <option value="Systems">Systems</option>
              <option value="Security">Security</option>
            </select>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium"
            >
              保存到词库
            </button>
          </form>
        )}

        {/* Search & Domain Filter */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索英文术语或中文译法..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {domainList.map((d) => {
              const active = activeDomain === d;
              return (
                <button
                  key={d}
                  onClick={() => setActiveDomain(d)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                    active
                      ? 'bg-blue-600 text-white'
                      : 'bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                  }`}
                >
                  {d === 'ALL' ? '全部领域' : d}
                </button>
              );
            })}
          </div>
        </div>

        {/* Table */}
        <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-zinc-50 dark:bg-zinc-800/70 border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
              <tr>
                <th className="px-4 py-3 font-medium">英文术语</th>
                <th className="px-4 py-3 font-medium">中文译法</th>
                <th className="px-4 py-3 font-medium">翻译策略</th>
                <th className="px-4 py-3 font-medium">领域</th>
                <th className="px-4 py-3 font-medium">来源</th>
                <th className="px-4 py-3 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
              {filtered.map((item) => (
                <tr
                  key={item.id}
                  className="hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                >
                  <td className="px-4 py-3 font-mono font-medium text-zinc-900 dark:text-zinc-100">
                    {item.en}
                  </td>
                  <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                    {item.strategy === 'keep_en' ? (
                      <span className="text-zinc-400">（保留英文原文）</span>
                    ) : (
                      item.zh
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${
                        item.strategy === 'keep_en'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : item.strategy === 'first_en'
                            ? 'bg-purple-500/15 text-purple-700 dark:text-purple-300'
                            : 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                      }`}
                    >
                      {item.strategy === 'keep_en'
                        ? '不翻译白名单'
                        : item.strategy === 'first_en'
                          ? '首次附英文'
                          : '强制译名'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">{item.domain}</td>
                  <td className="px-4 py-3">
                    {item.source === 'auto_paper' ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                        <Sparkles className="w-3 h-3" />
                        论文自动抽取
                      </span>
                    ) : (
                      <span className="text-[11px] text-zinc-400">全局词库</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => onDeleteTerm(item.id)}
                      className="p-1.5 rounded-md text-zinc-400 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                      title="删除术语"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

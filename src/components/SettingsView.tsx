/**
 * SettingsView.tsx — 引擎、外观、全局字号与数据库设置页面
 *
 * 教学说明：
 * 1. 采用「受控表单 (Controlled Inputs)」+ 泛型字段更新器 updateField<K> 保证类型安全。
 * 2. 字体排版使用舒适的 text-sm / text-base 阶梯，并新增「全局界面字号」调节：
 *    通过动态修改 HTML 根节点的 font-size（14 / 16 / 18 / 20px），利用 Tailwind 的 rem 单位
 *    让全软件所有界面的文字和控件同步缩放，不需要逐个组件硬编码改字号。
 */
import React from 'react';
import { Database, KeyRound, Layers, Monitor, Moon, Sun, Type } from 'lucide-react';
import { AppSettings, ThemeMode } from '../types';

interface SettingsViewProps {
  settings: AppSettings;
  onChangeSettings: (next: AppSettings) => void;
  onSaveSettings: (next: AppSettings) => void;
  onTestDeepSeek: () => void;
  onTestMysql: () => void;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
}

const FONT_SIZE_OPTIONS = [
  { size: 14, label: '紧凑', desc: '14px' },
  { size: 16, label: '标准', desc: '16px' },
  { size: 18, label: '舒适大号', desc: '18px' },
  { size: 20, label: '超大', desc: '20px' },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onChangeSettings,
  onSaveSettings,
  onTestDeepSeek,
  onTestMysql,
  themeMode,
  onChangeTheme,
}) => {
  const updateField = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    onChangeSettings({ ...settings, [key]: value });
  };

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col bg-[#f5f5f7] dark:bg-[#18181b]">
      {/* 顶部标题栏 */}
      <header className="app-drag h-14 shrink-0 px-6 flex items-center justify-between bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">引擎与系统设置</h1>
        <button
          onClick={() => onSaveSettings(settings)}
          className="app-no-drag px-4 py-2 rounded-lg text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm transition-colors"
        >
          保存设置
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-5xl grid grid-cols-1 lg:grid-cols-2 gap-6 text-sm">
          {/* 卡片 1：DeepSeek API 配置 */}
          <section className="p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-4">
            <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
              <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>DeepSeek 翻译与解析引擎</span>
            </div>

            <div className="space-y-1.5">
              <label className="text-zinc-600 dark:text-zinc-400 font-medium block">API Key</label>
              <input
                type="password"
                value={settings.deepseekApiKey}
                onChange={(e) => updateField('deepseekApiKey', e.target.value)}
                placeholder="sk-..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-zinc-600 dark:text-zinc-400 font-medium block">
                API Base URL
              </label>
              <input
                type="text"
                value={settings.deepseekBaseUrl}
                onChange={(e) => updateField('deepseekBaseUrl', e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-zinc-600 dark:text-zinc-400 font-medium block">模型选择</label>
                <select
                  value={settings.deepseekModel}
                  onChange={(e) =>
                    updateField(
                      'deepseekModel',
                      e.target.value as AppSettings['deepseekModel']
                    )
                  }
                  className="w-full px-3 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-sm"
                >
                  <option value="deepseek-chat">deepseek-chat（推荐）</option>
                  <option value="deepseek-reasoner">deepseek-reasoner</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-zinc-600 dark:text-zinc-400 font-medium block">
                  并发请求数：
                  <span className="font-mono text-zinc-900 dark:text-zinc-100">
                    {settings.concurrency}
                  </span>
                </label>
                <input
                  type="range"
                  min={1}
                  max={16}
                  value={settings.concurrency}
                  onChange={(e) => updateField('concurrency', Number(e.target.value))}
                  className="w-full accent-blue-600 mt-3"
                />
              </div>
            </div>

            <button
              onClick={onTestDeepSeek}
              className="px-4 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 text-sm font-medium transition-colors"
            >
              测试 API 连通性
            </button>
          </section>

          {/* 卡片 2：本地词库数据库（SQLite 默认 + MySQL 可选） */}
          <section className="p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-4">
            <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
              <Database className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>词库存储（SQLAlchemy）</span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  { id: 'sqlite', label: 'SQLite（免安装默认）' },
                  { id: 'mysql', label: 'MySQL（本机/远程）' },
                ] as const
              ).map((opt) => {
                const active = settings.dbType === opt.id;
                return (
                  <button
                    key={opt.id}
                    onClick={() => updateField('dbType', opt.id)}
                    className={`py-2.5 px-3 rounded-xl border text-sm font-medium transition-all ${
                      active
                        ? 'bg-blue-500/15 border-blue-500 text-blue-600 dark:text-blue-400'
                        : 'bg-zinc-50 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {settings.dbType === 'sqlite' ? (
              <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/80 dark:border-zinc-700/70 text-zinc-600 dark:text-zinc-400 leading-6 text-sm">
                开箱即用，无需先装数据库软件。词库、设置、翻译历史与论文解析都会自动保存在本地 SQLite 数据库中；等你后面装好 MySQL 后，切到右侧即可无缝迁移。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  value={settings.mysqlHost}
                  onChange={(e) => updateField('mysqlHost', e.target.value)}
                  placeholder="Host (127.0.0.1)"
                  className="px-3 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm"
                />
                <input
                  type="text"
                  value={settings.mysqlPort}
                  onChange={(e) => updateField('mysqlPort', e.target.value)}
                  placeholder="Port (3306)"
                  className="px-3 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm"
                />
                <input
                  type="text"
                  value={settings.mysqlDatabase}
                  onChange={(e) => updateField('mysqlDatabase', e.target.value)}
                  placeholder="Database"
                  className="px-3 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm"
                />
                <input
                  type="text"
                  value={settings.mysqlUser}
                  onChange={(e) => updateField('mysqlUser', e.target.value)}
                  placeholder="Username"
                  className="px-3 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm"
                />
                <input
                  type="password"
                  value={settings.mysqlPassword}
                  onChange={(e) => updateField('mysqlPassword', e.target.value)}
                  placeholder="Password"
                  className="col-span-2 px-3 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm"
                />
                <button
                  onClick={onTestMysql}
                  className="col-span-2 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 font-medium transition-colors"
                >
                  测试 MySQL 连接
                </button>
              </div>
            )}
          </section>

          {/* 卡片 3：PDFMathTranslate 与论文解析流水线开关 */}
          <section className="p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-3.5">
            <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
              <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>翻译排版与论文解析开关</span>
            </div>

            <label className="flex items-start gap-3 cursor-pointer text-zinc-700 dark:text-zinc-300 leading-6">
              <input
                type="checkbox"
                checked={settings.autoGenerateAnalysis}
                onChange={(e) => updateField('autoGenerateAnalysis', e.target.checked)}
                className="accent-blue-600 rounded mt-1 w-4 h-4 shrink-0"
              />
              <span>
                <strong className="text-zinc-900 dark:text-zinc-100 font-medium">
                  翻译时自动生成论文解析与 CCF 2026 等级评定
                </strong>
                <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                  自动核对 2026 年 CCF 官方目录（681 条）并生成 8 维度精读笔记
                </span>
              </span>
            </label>

            <label className="flex items-center gap-3 cursor-pointer text-zinc-700 dark:text-zinc-300 leading-6">
              <input
                type="checkbox"
                checked={settings.skipReferences}
                onChange={(e) => updateField('skipReferences', e.target.checked)}
                className="accent-blue-600 rounded w-4 h-4 shrink-0"
              />
              <span>跳过参考文献（References）不翻译（保留英文原文，节省 Token）</span>
            </label>

            <label className="flex items-center gap-3 cursor-pointer text-zinc-700 dark:text-zinc-300 leading-6">
              <input
                type="checkbox"
                checked={settings.autoExtractTerms}
                onChange={(e) => updateField('autoExtractTerms', e.target.checked)}
                className="accent-blue-600 rounded w-4 h-4 shrink-0"
              />
              <span>翻译前自动扫描摘要抽取本文专有名词</span>
            </label>

            <label className="flex items-center gap-3 cursor-pointer text-zinc-700 dark:text-zinc-300 leading-6">
              <input
                type="checkbox"
                checked={settings.protectMathAndCode}
                onChange={(e) => updateField('protectMathAndCode', e.target.checked)}
                className="accent-blue-600 rounded w-4 h-4 shrink-0"
              />
              <span>严格保护 LaTeX 公式、代码块与图表内嵌字体</span>
            </label>

            <label className="flex items-center gap-3 cursor-pointer text-zinc-700 dark:text-zinc-300 leading-6">
              <input
                type="checkbox"
                checked={settings.outputDualPdf}
                onChange={(e) => updateField('outputDualPdf', e.target.checked)}
                className="accent-blue-600 rounded w-4 h-4 shrink-0"
              />
              <span>同时保留双语对照版 PDF（*_dual.pdf）与纯中文版（*_mono.pdf）</span>
            </label>
          </section>

          {/* 卡片 4：外观主题与全局界面字号 */}
          <section className="p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-5">
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                <Type className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>全局界面字体大小</span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                实时等比调节整个软件的文字舒适度，点击即刻生效（记得点右上角保存设置）。
              </p>
              <div className="grid grid-cols-4 gap-2">
                {FONT_SIZE_OPTIONS.map((opt) => {
                  const active = (settings.uiFontSize || 16) === opt.size;
                  return (
                    <button
                      key={opt.size}
                      onClick={() => updateField('uiFontSize', opt.size)}
                      className={`py-2.5 px-2 rounded-xl border text-center transition-all ${
                        active
                          ? 'bg-blue-600 border-blue-600 text-white font-semibold shadow-sm'
                          : 'bg-zinc-50 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-700'
                      }`}
                    >
                      <div className="text-sm">{opt.label}</div>
                      <div
                        className={`text-[11px] font-mono ${
                          active ? 'text-blue-100' : 'text-zinc-400'
                        }`}
                      >
                        {opt.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-zinc-100 dark:border-zinc-800 space-y-3">
              <div className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                深色 / 浅色外观
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                {(
                  [
                    { mode: 'light', label: '浅色', icon: <Sun className="w-4 h-4" /> },
                    { mode: 'dark', label: '深色', icon: <Moon className="w-4 h-4" /> },
                    { mode: 'system', label: '跟随系统', icon: <Monitor className="w-4 h-4" /> },
                  ] as { mode: ThemeMode; label: string; icon: React.ReactNode }[]
                ).map((item) => {
                  const active = themeMode === item.mode;
                  return (
                    <button
                      key={item.mode}
                      onClick={() => onChangeTheme(item.mode)}
                      className={`flex flex-col items-center justify-center gap-1.5 py-3 rounded-xl border text-sm transition-all ${
                        active
                          ? 'bg-blue-500/15 border-blue-500 text-blue-600 dark:text-blue-400 font-semibold'
                          : 'bg-zinc-50 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-700'
                      }`}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

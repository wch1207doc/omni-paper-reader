/**
 * SettingsView.tsx — 引擎、外观、全局字号与数据库设置页面
 *
 * 教学说明：
 * 1. 采用「受控表单 (Controlled Inputs)」+ 泛型字段更新器 updateField<K> 保证类型安全。
 * 2. 字体排版使用舒适的 text-sm / text-base 阶梯，并新增「全局界面字号」调节：
 *    通过动态修改 HTML 根节点的 font-size（14 / 16 / 18 / 20px），利用 Tailwind 的 rem 单位
 *    让全软件所有界面的文字和控件同步缩放，不需要逐个组件硬编码改字号。
 */
import React, { useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Database,
  FolderOpen,
  HardDrive,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  Sun,
  Trash2,
  Type,
  UserCog,
} from 'lucide-react';
import {
  AppSettings,
  AuthUser,
  CacheStats,
  ColorThemeId,
  LlmProviderId,
  LlmProviderProfile,
  LocalPaperCacheInfo,
  ThemeMode,
} from '../types';
import {
  clearMobilePaperCache,
  getMobilePaperCacheInfo,
  isNativeCapacitor,
} from '../utils/nativeBridge';
import { APP_VERSION, hasNewerVersion } from '../version';

interface SettingsViewProps {
  settings: AppSettings;
  onChangeSettings: (next: AppSettings) => void;
  onSaveSettings: (next: AppSettings) => void;
  onTestDeepSeek: () => void;
  onTestMysql: () => void;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  cacheStats: CacheStats | null;
  onCleanupCache: (opts: { clearAllText?: boolean; cleanExpiredPdf?: boolean }) => Promise<void>;
  serverMode: 'local' | 'cloud';
  currentUser: AuthUser | null;
  latestServerVersion?: string;
  checkingUpdate?: boolean;
  onCheckUpdate: () => Promise<void>;
  onRequestLogout: () => void;
  onOpenAccountPage: () => void;
}

const FONT_SIZE_OPTIONS = [
  { size: 14, label: '紧凑', desc: '14px' },
  { size: 16, label: '标准', desc: '16px' },
  { size: 18, label: '舒适大号', desc: '18px' },
  { size: 20, label: '超大', desc: '20px' },
];

const CACHE_RETENTION_OPTIONS = [
  { days: 7, label: '7 天', desc: '省空间' },
  { days: 30, label: '30 天', desc: '推荐' },
  { days: 90, label: '90 天', desc: '一季度' },
  { days: 180, label: '180 天', desc: '半年' },
  { days: 0, label: '永不删除', desc: '永久保留' },
];

// 各大模型服务商预设模型选项与使用提示
const PROVIDER_META: {
  id: LlmProviderId;
  shortLabel: string;
  models: { id: string; label: string }[];
  tip: string;
}[] = [
  {
    id: 'deepseek',
    shortLabel: 'DeepSeek',
    models: [
      { id: 'deepseek-chat', label: 'deepseek-chat（推荐）' },
      { id: 'deepseek-reasoner', label: 'deepseek-reasoner' },
    ],
    tip: '性价比极高，学术英文翻译与结构化论文解析首选。',
  },
  {
    id: 'qwen',
    shortLabel: '通义千问',
    models: [
      { id: 'qwen-plus', label: 'qwen-plus（推荐）' },
      { id: 'qwen-turbo', label: 'qwen-turbo（高速）' },
      { id: 'qwen-max', label: 'qwen-max（旗舰）' },
      { id: 'qwen-mt-turbo', label: 'qwen-mt-turbo（专攻翻译）' },
    ],
    tip: '阿里云百炼 OpenAI 兼容接口，中文表达流畅，翻译速度极快。',
  },
  {
    id: 'doubao',
    shortLabel: '豆包 Doubao',
    models: [
      { id: 'doubao-1-5-pro-32k-250115', label: 'doubao-1.5-pro' },
      { id: 'doubao-1-5-lite-32k-250115', label: 'doubao-1.5-lite' },
      { id: 'doubao-seed-1-6-250615', label: 'doubao-seed-1.6' },
    ],
    tip: '火山引擎方舟 API：下方「模型名称」既可直接选预设，也可直接粘贴你的 ep-2025... 推理接入点 ID。',
  },
  {
    id: 'zhipu',
    shortLabel: '智谱 GLM',
    models: [
      { id: 'glm-4-flash', label: 'glm-4-flash（免费）' },
      { id: 'glm-4-air', label: 'glm-4-air' },
      { id: 'glm-4-plus', label: 'glm-4-plus' },
    ],
    tip: 'glm-4-flash 免费不花钱，日常编程帮助文档快译非常适合。',
  },
  {
    id: 'kimi',
    shortLabel: 'Kimi',
    models: [
      { id: 'moonshot-v1-8k', label: 'moonshot-v1-8k' },
      { id: 'moonshot-v1-32k', label: 'moonshot-v1-32k' },
      { id: 'kimi-k2-0711-preview', label: 'kimi-k2' },
    ],
    tip: '月之暗面长上下文模型，适合长段落学术润色与精读解析。',
  },
  {
    id: 'openai',
    shortLabel: 'OpenAI',
    models: [
      { id: 'gpt-4o-mini', label: 'gpt-4o-mini' },
      { id: 'gpt-4o', label: 'gpt-4o' },
      { id: 'gpt-4.1-mini', label: 'gpt-4.1-mini' },
    ],
    tip: '支持 OpenAI 官方接口或任意第三方中转 Base URL。',
  },
  {
    id: 'custom',
    shortLabel: '自定义接口',
    models: [
      { id: 'qwen2.5:14b', label: 'Ollama 本地模型' },
      { id: 'deepseek-ai/DeepSeek-V3', label: '硅基流动' },
    ],
    tip: '支持 Ollama 本地离线模型、硅基流动、OpenRouter 等任意 OpenAI 兼容 API。',
  },
];

// Google Chrome 风格双色圆盘配色预设（上半圆为柔和浅底色，下半圆为主强调色）
const CHROME_COLOR_THEMES: {
  id: ColorThemeId;
  label: string;
  topColor: string;
  bottomColor: string;
}[] = [
  { id: 'chrome_blue', label: '谷歌蓝', topColor: '#dbeafe', bottomColor: '#2563eb' },
  { id: 'chrome_mint', label: '薄荷青', topColor: '#ccfbf1', bottomColor: '#0d9488' },
  { id: 'chrome_lavender', label: '薰衣草紫', topColor: '#ede9fe', bottomColor: '#7c3aed' },
  { id: 'chrome_rose', label: '樱花玫瑰', topColor: '#ffe4e6', bottomColor: '#e11d48' },
  { id: 'chrome_amber', label: '暖阳杏黄', topColor: '#fef3c7', bottomColor: '#d97706' },
  { id: 'chrome_sage', label: '鼠尾草绿', topColor: '#dcfce7', bottomColor: '#16a34a' },
  { id: 'chrome_indigo', label: '午夜靛蓝', topColor: '#e0e7ff', bottomColor: '#4f46e5' },
  { id: 'chrome_graphite', label: '极简石墨', topColor: '#e4e4e7', bottomColor: '#3f3f46' },
];

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onChangeSettings,
  onSaveSettings,
  onTestDeepSeek,
  onTestMysql,
  themeMode,
  onChangeTheme,
  cacheStats,
  onCleanupCache,
  serverMode,
  currentUser,
  latestServerVersion,
  checkingUpdate = false,
  onCheckUpdate,
  onRequestLogout,
  onOpenAccountPage,
}) => {
  const [cleaning, setCleaning] = useState(false);
  const updateAvailable = hasNewerVersion(latestServerVersion, APP_VERSION);

  const updateField = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    const next = { ...settings, [key]: value };
    onChangeSettings(next);
    // 主题配色、全局字号、缓存周期与「已填好 Key 的引擎切换」修改后立刻自动同步云端，彻底防止忘记点保存！
    if (key === 'colorTheme' || key === 'uiFontSize' || key === 'cacheRetentionDays') {
      onSaveSettings(next);
    } else if (key === 'activeProvider') {
      const targetId = value as LlmProviderId;
      const targetKey = (next.providerProfiles?.[targetId]?.apiKey || '').trim();
      if (targetKey) {
        onSaveSettings(next);
      }
    }
  };

  const activeProviderId: LlmProviderId = settings.activeProvider || 'deepseek';
  const activeProfile: LlmProviderProfile = settings.providerProfiles?.[activeProviderId] || {
    name: 'DeepSeek',
    apiKey: settings.deepseekApiKey || '',
    baseUrl: settings.deepseekBaseUrl || 'https://api.deepseek.com',
    model: settings.deepseekModel || 'deepseek-chat',
  };
  const activeProviderMeta =
    PROVIDER_META.find((p) => p.id === activeProviderId) || PROVIDER_META[0];

  const updateActiveProfile = (patch: Partial<LlmProviderProfile>, autoSaveIfConfigured = false) => {
    const nextProfile: LlmProviderProfile = { ...activeProfile, ...patch };
    const nextProfiles = {
      ...(settings.providerProfiles || {}),
      [activeProviderId]: nextProfile,
    } as Record<LlmProviderId, LlmProviderProfile>;
    const nextSettings: AppSettings = {
      ...settings,
      providerProfiles: nextProfiles,
      // 若正在编辑 DeepSeek，同步更新旧兼容字段
      ...(activeProviderId === 'deepseek'
        ? {
            deepseekApiKey: nextProfile.apiKey,
            deepseekBaseUrl: nextProfile.baseUrl,
            deepseekModel: nextProfile.model,
          }
        : {}),
    };
    onChangeSettings(nextSettings);
    if (autoSaveIfConfigured && nextProfile.apiKey.trim()) {
      onSaveSettings(nextSettings);
    }
  };

  const [localPaperCache, setLocalPaperCache] = useState<LocalPaperCacheInfo | null>(null);
  const [clearingLocalPdf, setClearingLocalPdf] = useState(false);

  const refreshLocalPaperCache = async () => {
    if (window.scholarflow?.getLocalPaperCacheInfo) {
      const info = await window.scholarflow.getLocalPaperCacheInfo().catch(() => null);
      if (info) setLocalPaperCache(info);
    } else if (isNativeCapacitor()) {
      const info = await getMobilePaperCacheInfo().catch(() => null);
      if (info) setLocalPaperCache(info);
    }
  };

  useEffect(() => {
    refreshLocalPaperCache();
  }, []);

  const handleClearLocalPaperCache = async () => {
    if (
      !window.confirm(
        '确定要清理本机已下载的 PDF 缓存副本吗？\n云端文献、译文与费用记录不会受任何影响，下次打开时会重新从云端缓存一份。'
      )
    ) {
      return;
    }
    setClearingLocalPdf(true);
    try {
      if (window.scholarflow?.clearLocalPaperCache) {
        await window.scholarflow.clearLocalPaperCache();
      } else if (isNativeCapacitor()) {
        await clearMobilePaperCache();
      }
      await refreshLocalPaperCache();
    } finally {
      setClearingLocalPdf(false);
    }
  };

  const runCleanup = async (opts: { clearAllText?: boolean; cleanExpiredPdf?: boolean }) => {
    setCleaning(true);
    try {
      await onCleanupCache(opts);
    } finally {
      setCleaning(false);
    }
  };

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col app-canvas transition-colors duration-200">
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

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="max-w-5xl grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6 text-sm">
          {/* 卡片 0：个人账号云同步与版本更新检查（Mac / Windows / vivo Pad / iPhone / Web 五端完全一致） */}
          <section className="lg:col-span-2 p-5 sm:p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  <Cloud className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>个人账号与版本更新</span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/15 text-blue-700 dark:text-blue-300">
                    全端云同步
                  </span>
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  个人外观配色、字号、深浅色、API Key、词库与文献均自动实时同步至所有设备
                </p>
              </div>

              {serverMode === 'cloud' && currentUser && (
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={onOpenAccountPage}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-blue-200 dark:border-blue-800/60 bg-blue-500/10 hover:bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-medium"
                  >
                    <UserCog className="w-3.5 h-3.5" />
                    <span>进入个人账号页</span>
                  </button>
                  <button
                    onClick={onRequestLogout}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-500/10 hover:bg-red-500/15 text-red-600 dark:text-red-400 text-xs font-medium"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>更换 / 退出账号</span>
                  </button>
                </div>
              )}
            </div>

            {/* 已登录的个人账号详细信息展示条 */}
            {serverMode === 'cloud' && currentUser && (
              <div className="p-3.5 rounded-2xl bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200/80 dark:border-zinc-700/70 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-blue-600 text-white font-bold text-base flex items-center justify-center shrink-0">
                    {(currentUser.username || 'U').slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                      <span>{currentUser.username}</span>
                      {currentUser.createdAt && (
                        <span className="text-[11px] font-normal text-zinc-400">
                          注册于 {currentUser.createdAt}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                      绑定邮箱：{currentUser.email || '未绑定'}
                    </div>
                  </div>
                </div>
                <span className="text-[11px] px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-medium">
                  所有个人设置已开启云同步
                </span>
              </div>
            )}

            {/* 软件版本与主动检查更新条 */}
            <div className="pt-3 border-t border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 flex-wrap text-xs">
                <span className="text-zinc-500 dark:text-zinc-400">当前客户端版本：</span>
                <span className="px-2.5 py-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                  v{APP_VERSION}
                </span>
                {updateAvailable && latestServerVersion ? (
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium">
                    发现新版本 v{latestServerVersion}
                  </span>
                ) : (
                  <span className="text-zinc-400">每次启动自动静默检测更新</span>
                )}
              </div>

              <button
                disabled={checkingUpdate}
                onClick={onCheckUpdate}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-100 text-xs font-medium disabled:opacity-60 transition-colors"
              >
                {checkingUpdate ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>{checkingUpdate ? '检查中...' : '检查更新'}</span>
              </button>
            </div>
          </section>

          {/* 卡片 1：多厂商 AI 翻译与解析引擎配置（DeepSeek / 通义千问 / 豆包 / 智谱 / Kimi / OpenAI / 自定义） */}
          <section className="p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>AI 翻译与解析引擎</span>
              </div>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-medium font-mono">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                当前启用：{activeProfile.name} · {activeProfile.model}
              </span>
            </div>

            {/* 服务商一键切换胶囊 */}
            <div className="flex flex-wrap gap-1.5">
              {PROVIDER_META.map((p) => {
                const active = activeProviderId === p.id;
                const configured = Boolean(settings.providerProfiles?.[p.id]?.apiKey?.trim());
                return (
                  <button
                    key={p.id}
                    onClick={() => updateField('activeProvider', p.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-all ${
                      active
                        ? 'bg-blue-600 border-blue-600 text-white shadow-sm'
                        : 'bg-zinc-50 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-700'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        configured
                          ? active
                            ? 'bg-emerald-300'
                            : 'bg-emerald-500'
                          : active
                            ? 'bg-white/40'
                            : 'bg-zinc-300 dark:bg-zinc-600'
                      }`}
                    />
                    <span>{p.shortLabel}</span>
                  </button>
                );
              })}
            </div>

            <div className="px-3 py-2 rounded-xl bg-blue-500/10 border border-blue-500/20 text-xs text-zinc-700 dark:text-zinc-300 leading-5">
              {activeProviderMeta.tip}
            </div>

            <div className="space-y-1.5">
              <label className="text-zinc-600 dark:text-zinc-400 font-medium block">
                {activeProfile.name} API Key
              </label>
              <input
                type="password"
                value={activeProfile.apiKey}
                onChange={(e) => updateActiveProfile({ apiKey: e.target.value })}
                placeholder={
                  activeProviderId === 'custom'
                    ? '本地 Ollama 可随便填如 ollama，云端中转站填真实 Key'
                    : 'sk-...'
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-zinc-600 dark:text-zinc-400 font-medium block">
                API Base URL（OpenAI 兼容地址）
              </label>
              <input
                type="text"
                value={activeProfile.baseUrl}
                onChange={(e) => updateActiveProfile({ baseUrl: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-zinc-600 dark:text-zinc-400 font-medium">
                  模型名称 / Endpoint ID
                </label>
                <span className="text-[11px] text-zinc-400">可点下方快选或手工输入</span>
              </div>
              <input
                type="text"
                value={activeProfile.model}
                onChange={(e) => updateActiveProfile({ model: e.target.value })}
                placeholder="输入模型名或火山引擎 ep-... 接入点 ID"
                className="w-full px-3.5 py-2 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
              <div className="flex flex-wrap gap-1.5">
                {activeProviderMeta.models.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => updateActiveProfile({ model: m.id }, true)}
                    className={`px-2 py-1 rounded-md text-[11px] font-mono transition-colors ${
                      activeProfile.model === m.id
                        ? 'bg-blue-500/15 text-blue-600 dark:text-blue-400 font-semibold border border-blue-500/40'
                        : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
              <div className="flex-1 min-w-[160px] space-y-1">
                <label className="text-zinc-600 dark:text-zinc-400 text-xs font-medium block">
                  PDF 并发翻译线程：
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
                  className="w-full accent-blue-600"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={onTestDeepSeek}
                  className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 text-sm font-medium transition-colors"
                >
                  测试当前 API
                </button>
                <button
                  onClick={() => onSaveSettings(settings)}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium shadow-sm transition-colors"
                >
                  保存并启用此引擎
                </button>
              </div>
            </div>
          </section>

          {/* 卡片 2：外观主题、Chrome 配色与全局界面字号 */}
          <section className="p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-5">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  <Palette className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>软件配色方案（Chrome 风格）</span>
                </div>
                <span className="text-xs text-zinc-400">点击即刻预览</span>
              </div>

              <div className="grid grid-cols-4 gap-2.5">
                {CHROME_COLOR_THEMES.map((preset) => {
                  const active = (settings.colorTheme || 'chrome_blue') === preset.id;
                  return (
                    <button
                      key={preset.id}
                      onClick={() => updateField('colorTheme', preset.id)}
                      className={`flex flex-col items-center gap-1.5 py-2.5 px-2 rounded-xl border transition-all ${
                        active
                          ? 'bg-blue-500/15 border-blue-500 ring-1 ring-blue-500/30'
                          : 'bg-zinc-50 dark:bg-zinc-800/70 border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-700'
                      }`}
                    >
                      <span className="relative w-8 h-8 rounded-full overflow-hidden border border-black/10 dark:border-white/15 shadow-sm flex flex-col">
                        <span
                          className="w-full h-1/2"
                          style={{ backgroundColor: preset.topColor }}
                        />
                        <span
                          className="w-full h-1/2"
                          style={{ backgroundColor: preset.bottomColor }}
                        />
                        {active && (
                          <span className="absolute inset-0 flex items-center justify-center bg-black/20 text-white">
                            <Check className="w-4 h-4 stroke-[3]" />
                          </span>
                        )}
                      </span>
                      <span
                        className={`text-xs ${
                          active
                            ? 'font-semibold text-blue-600 dark:text-blue-400'
                            : 'text-zinc-600 dark:text-zinc-300'
                        }`}
                      >
                        {preset.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-zinc-100 dark:border-zinc-800 space-y-3">
              <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                <Type className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>全局界面字体大小</span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {FONT_SIZE_OPTIONS.map((opt) => {
                  const active = (settings.uiFontSize || 16) === opt.size;
                  return (
                    <button
                      key={opt.size}
                      onClick={() => updateField('uiFontSize', opt.size)}
                      className={`py-2 px-2 rounded-xl border text-center transition-all ${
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
                      className={`flex flex-col items-center justify-center gap-1.5 py-2.5 rounded-xl border text-sm transition-all ${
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

          {/* 卡片 3：PDFMathTranslate 与论文解析流水线开关 */}
          <section className="lg:col-span-2 p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-3.5">
            <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
              <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>翻译排版与论文解析开关</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3">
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
                    自动核对 2026 年 CCF 官方目录（681 条）并生成 8 维度精读简介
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
                <span>跳过参考文献（References）不翻译（保留原文，节省 Token）</span>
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
            </div>
          </section>

          {/* 卡片 4：统一「存储管理」（本地文件位置一键打开 + 数据库引擎 + 缓存自动清理） */}
          <section className="lg:col-span-2 p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  <HardDrive className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>存储管理（文件位置 · 数据库 · 缓存清理）</span>
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  统一管理本地词库/历史数据库、译文 PDF 输出目录以及本地缓存自动清理策略；清理缓存绝不会删除「费用统计」账单。
                </p>
              </div>
              {cacheStats && (
                <span className="px-3 py-1 rounded-full bg-zinc-100 dark:bg-zinc-800 text-xs font-mono text-zinc-600 dark:text-zinc-300">
                  总计占用：{formatBytes(cacheStats.totalBytes)}
                </span>
              )}
            </div>

            {/* 子区块 A：本机文献秒开缓存（直达本地文件夹，由用户自主决定删不删，减轻服务器重复下载压力） */}
            {localPaperCache && (
              <div className="p-4 rounded-xl bg-emerald-500/8 dark:bg-emerald-500/10 border border-emerald-500/30 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-200 inline-flex items-center gap-1.5">
                    <FolderOpen className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    本机已缓存的云端文献（打开过一次自动存本机，再次打开零流量秒开）
                  </span>
                  <span className="text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                    {localPaperCache.fileCount} 个文件 · {formatBytes(localPaperCache.totalBytes)}
                  </span>
                </div>
                <div
                  className="text-[11px] font-mono text-zinc-600 dark:text-zinc-400 truncate"
                  title={localPaperCache.dirPath}
                >
                  存储位置：{localPaperCache.dirPath}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    你可随时直达本地文件夹自行查看/删除单篇副本，删除本机副本绝不影响云端文献
                  </span>
                  <div className="flex items-center gap-2">
                    {window.scholarflow?.openLocalPaperCacheDir && (
                      <button
                        type="button"
                        onClick={() => window.scholarflow?.openLocalPaperCacheDir?.()}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium shadow-sm transition-colors"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>直达本地缓存文件夹</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={clearingLocalPdf || localPaperCache.fileCount === 0}
                      onClick={handleClearLocalPaperCache}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:bg-red-50 dark:hover:bg-red-900/20 text-xs font-medium text-zinc-700 dark:text-zinc-200 disabled:opacity-50 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-red-500" />
                      <span>{clearingLocalPdf ? '清理中...' : '清空本机副本'}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 子区块 A2：云端/服务端存储统计卡片 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200/80 dark:border-zinc-700/70 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-100 inline-flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 text-blue-500" />
                    本地数据库（词库 / 文件夹 / 快译缓存）
                  </span>
                  <span className="text-xs font-mono text-zinc-500">
                    {formatBytes(cacheStats?.dbBytes || 0)}
                  </span>
                </div>
                <div
                  className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate"
                  title={cacheStats?.dbPath || ''}
                >
                  {cacheStats?.dbPath || 'backend/data/scholarflow.db'}
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-mono">
                    含文本快译缓存 {cacheStats?.textCacheCount || 0} 条（
                    {formatBytes(cacheStats?.textCacheBytes || 0)}）
                  </span>
                  <button
                    onClick={() => {
                      const target = cacheStats?.dbPath || cacheStats?.dataDir;
                      if (target && window.scholarflow) window.scholarflow.revealPath(target);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-blue-500" />
                    <span>打开位置</span>
                  </button>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200/80 dark:border-zinc-700/70 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-100 inline-flex items-center gap-1.5">
                    <FolderOpen className="w-3.5 h-3.5 text-emerald-500" />
                    译文 PDF 与论文解析输出目录
                  </span>
                  <span className="text-xs font-mono text-zinc-500">
                    {cacheStats?.pdfCacheCount || 0} 个文件 ·{' '}
                    {formatBytes(cacheStats?.pdfCacheBytes || 0)}
                  </span>
                </div>
                <div
                  className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate"
                  title={cacheStats?.outputDir || ''}
                >
                  {cacheStats?.outputDir || 'backend/data/outputs'}
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-zinc-400">
                    存放所有中文译文、双语 PDF 与 .md 解析笔记
                  </span>
                  <button
                    onClick={() => {
                      if (cacheStats?.outputDir && window.scholarflow) {
                        window.scholarflow.openExternalPath(cacheStats.outputDir, null);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-emerald-500" />
                    <span>打开文件夹</span>
                  </button>
                </div>
              </div>
            </div>

            {/* 子区块 B：数据库引擎选择（SQLite / MySQL） */}
            <div className="pt-4 border-t border-zinc-100 dark:border-zinc-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="font-medium text-zinc-800 dark:text-zinc-200">
                  数据库存储引擎（SQLAlchemy）
                </span>
                <div className="inline-flex items-center gap-2">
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
                        className={`py-1.5 px-3 rounded-lg border text-xs font-medium transition-all ${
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
              </div>

              {settings.dbType === 'mysql' && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-1">
                  <input
                    type="text"
                    value={settings.mysqlHost}
                    onChange={(e) => updateField('mysqlHost', e.target.value)}
                    placeholder="Host (127.0.0.1)"
                    className="px-3 py-2 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-xs"
                  />
                  <input
                    type="text"
                    value={settings.mysqlPort}
                    onChange={(e) => updateField('mysqlPort', e.target.value)}
                    placeholder="Port (3306)"
                    className="px-3 py-2 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-xs"
                  />
                  <input
                    type="text"
                    value={settings.mysqlDatabase}
                    onChange={(e) => updateField('mysqlDatabase', e.target.value)}
                    placeholder="Database"
                    className="px-3 py-2 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-xs"
                  />
                  <input
                    type="text"
                    value={settings.mysqlUser}
                    onChange={(e) => updateField('mysqlUser', e.target.value)}
                    placeholder="Username"
                    className="px-3 py-2 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-xs"
                  />
                  <input
                    type="password"
                    value={settings.mysqlPassword}
                    onChange={(e) => updateField('mysqlPassword', e.target.value)}
                    placeholder="Password"
                    className="px-3 py-2 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-xs"
                  />
                  <button
                    onClick={onTestMysql}
                    className="col-span-2 sm:col-span-5 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 text-xs font-medium transition-colors"
                  >
                    测试 MySQL 连接
                  </button>
                </div>
              )}
            </div>

            {/* 子区块 C：本地缓存自动保留时长与手动清理 */}
            <div className="pt-4 border-t border-zinc-100 dark:border-zinc-800 space-y-3">
              <label className="text-zinc-700 dark:text-zinc-300 font-medium block">
                本地翻译缓存自动保留时长（超期未使用的文本缓存启动时自动删除）
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                {CACHE_RETENTION_OPTIONS.map((opt) => {
                  const active = (settings.cacheRetentionDays ?? 30) === opt.days;
                  return (
                    <button
                      key={opt.days}
                      onClick={() => updateField('cacheRetentionDays', opt.days)}
                      className={`py-2 px-3 rounded-xl border text-center transition-all ${
                        active
                          ? 'bg-emerald-600 border-emerald-600 text-white font-semibold shadow-sm'
                          : 'bg-zinc-50 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-700'
                      }`}
                    >
                      <div className="text-sm">{opt.label}</div>
                      <div
                        className={`text-[11px] ${
                          active ? 'text-emerald-100' : 'text-zinc-400'
                        }`}
                      >
                        {opt.desc}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
                <label className="flex items-center gap-3 cursor-pointer text-zinc-700 dark:text-zinc-300 text-xs">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.autoCleanPdfCache)}
                    onChange={(e) => updateField('autoCleanPdfCache', e.target.checked)}
                    className="accent-emerald-600 rounded w-4 h-4 shrink-0"
                  />
                  <span>
                    到期一并清理超过期限的旧 PDF 译文文件（自动跳过文献管理库中标记为「永久保留」的文献，永久保留费用账单）
                  </span>
                </label>

                <div className="flex items-center gap-2">
                  <button
                    disabled={cleaning}
                    onClick={() =>
                      runCleanup({
                        clearAllText: false,
                        cleanExpiredPdf: Boolean(settings.autoCleanPdfCache),
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 text-xs font-medium disabled:opacity-50 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>立即清理过期缓存</span>
                  </button>
                  <button
                    disabled={cleaning}
                    onClick={() => runCleanup({ clearAllText: true, cleanExpiredPdf: false })}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-500/10 hover:bg-red-500/15 text-red-600 dark:text-red-400 text-xs font-medium disabled:opacity-50 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>清空全部文本缓存</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

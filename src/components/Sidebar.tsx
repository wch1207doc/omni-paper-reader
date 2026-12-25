/**
 * Sidebar.tsx — 左侧 macOS 毛玻璃导航栏组件
 *
 * 教学说明：
 * 1. `backdrop-blur-xl` + 半透明背景配合 Electron 的 `vibrancy: 'sidebar'` 实现原生毛玻璃质感。
 * 2. 顶部留出 `h-12` 的 `app-drag` 拖拽区，既给左上角红黄绿交通灯留位，又支持按住拖动窗口。
 * 3. 底部内置「浅色 / 深色 / 跟随系统」三态切换器，随时切换深色模式。
 */
import React from 'react';
import {
  BookOpen,
  Coins,
  FolderKanban,
  Languages,
  ListChecks,
  MessageSquareText,
  Monitor,
  Moon,
  Settings,
  Sun,
} from 'lucide-react';
import { NavTab, ThemeMode } from '../types';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  libraryCount: number;
  glossaryCount: number;
  taskCount: number;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  hasApiKey: boolean;
  activeProviderName: string;
  dbType: 'sqlite' | 'mysql';
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  libraryCount,
  glossaryCount,
  taskCount,
  themeMode,
  onChangeTheme,
  hasApiKey,
  activeProviderName,
  dbType,
}) => {
  const navItems: { id: NavTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    {
      id: 'library',
      label: '文献管理库',
      icon: <FolderKanban className="w-4 h-4" />,
      badge: libraryCount,
    },
    { id: 'workspace', label: '文献翻译', icon: <Languages className="w-4 h-4" /> },
    { id: 'text_translate', label: '文本快译', icon: <MessageSquareText className="w-4 h-4" /> },
    {
      id: 'glossary',
      label: '本地词库',
      icon: <BookOpen className="w-4 h-4" />,
      badge: glossaryCount,
    },
    {
      id: 'tasks',
      label: '翻译历史',
      icon: <ListChecks className="w-4 h-4" />,
      badge: taskCount,
    },
    { id: 'costs', label: '费用统计', icon: <Coins className="w-4 h-4" /> },
    { id: 'settings', label: '引擎设置', icon: <Settings className="w-4 h-4" /> },
  ];

  const themeOptions: { mode: ThemeMode; icon: React.ReactNode; title: string }[] = [
    { mode: 'light', icon: <Sun className="w-3.5 h-3.5" />, title: '浅色模式' },
    { mode: 'dark', icon: <Moon className="w-3.5 h-3.5" />, title: '深色模式' },
    { mode: 'system', icon: <Monitor className="w-3.5 h-3.5" />, title: '跟随系统' },
  ];

  return (
    <aside className="w-[220px] shrink-0 h-full flex flex-col border-r border-zinc-200/80 dark:border-zinc-800/90 app-sidebar backdrop-blur-xl select-none transition-colors duration-200">
      {/* Top draggable area reserving space for macOS traffic lights */}
      <div className="app-drag h-12 shrink-0" />

      {/* Brand Header */}
      <div className="px-4 pb-4 flex items-center gap-2.5">
        <img
          src="./app-icon.png"
          alt="全能文献阅读工具"
          className="w-8 h-8 rounded-lg shadow-sm shrink-0 border border-black/5 dark:border-white/10"
        />
        <div className="min-w-0">
          <div className="text-[14px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 leading-tight truncate">
            全能文献阅读工具
          </div>
          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
            阅读 · 翻译 · 文献管理
          </div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-2.5 space-y-1">
        {navItems.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectTab(item.id)}
              className={`app-no-drag w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors ${
                active
                  ? 'bg-blue-500/15 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400'
                  : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70'
              }`}
            >
              <span className={active ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-500 dark:text-zinc-400'}>
                {item.icon}
              </span>
              <span className="truncate">{item.label}</span>
              {item.badge !== undefined && (
                <span
                  className={`ml-auto text-[11px] px-1.5 py-0.5 rounded-md font-mono ${
                    active
                      ? 'bg-blue-500/15 text-blue-600 dark:text-blue-300'
                      : 'bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Theme Switcher & Engine Status */}
      <div className="p-3 space-y-2.5">
        {/* Light / Dark / System Segmented Switcher */}
        <div className="flex items-center justify-between p-1 rounded-lg bg-zinc-200/70 dark:bg-zinc-800/90 border border-zinc-200/80 dark:border-zinc-700/60">
          {themeOptions.map((opt) => {
            const active = themeMode === opt.mode;
            return (
              <button
                key={opt.mode}
                title={opt.title}
                onClick={() => onChangeTheme(opt.mode)}
                className={`app-no-drag flex-1 flex items-center justify-center gap-1 py-1 rounded-md text-xs transition-all ${
                  active
                    ? 'bg-white dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100 shadow-sm font-medium'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                {opt.icon}
              </button>
            );
          })}
        </div>

        {/* Status Card */}
        <div className="p-3 rounded-xl bg-white/80 dark:bg-zinc-800/70 border border-zinc-200/80 dark:border-zinc-700/70 shadow-sm space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200">
            <span
              className={`w-2 h-2 rounded-full ${
                hasApiKey ? 'bg-emerald-500' : 'bg-amber-400'
              }`}
            />
            <span className="truncate">
              {activeProviderName} · {hasApiKey ? 'Ready' : '待配置'}
            </span>
          </div>
          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center justify-between">
            <span>PDFMathTranslate</span>
            <span className="font-mono uppercase">{dbType}</span>
          </div>
        </div>
      </div>
    </aside>
  );
};

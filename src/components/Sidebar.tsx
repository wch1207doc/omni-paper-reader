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
  ChevronRight,
  Coins,
  FolderKanban,
  Languages,
  ListChecks,
  LogOut,
  MessageSquareText,
  Monitor,
  Moon,
  RefreshCw,
  Settings,
  Sun,
} from 'lucide-react';
import { AuthUser, NavTab, ThemeMode } from '../types';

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
  serverMode?: 'local' | 'cloud';
  currentUser?: AuthUser | null;
  syncing?: boolean;
  onSyncAll?: () => void;
  onOpenAccountPage?: () => void;
  onRequestLogout?: () => void;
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
  serverMode = 'local',
  currentUser,
  syncing = false,
  onSyncAll,
  onOpenAccountPage,
  onRequestLogout,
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
    <aside className="hidden lg:flex w-[220px] shrink-0 h-full flex-col border-r border-zinc-200/80 dark:border-zinc-800/90 app-sidebar backdrop-blur-xl select-none transition-colors duration-200">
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

      {/* Bottom Account Card, Theme Switcher & Engine Status */}
      <div className="p-3 space-y-2.5">
        {/* 云端已登录账号信息卡片（点击进入独立「个人账号与安全」页面，右侧退出按钮带二次确认） */}
        {serverMode === 'cloud' && currentUser && (
          <div
            className={`app-no-drag p-2.5 rounded-xl border shadow-sm flex items-center gap-2 transition-colors ${
              activeTab === 'account'
                ? 'bg-blue-500/15 border-blue-500/40'
                : 'bg-white/90 dark:bg-zinc-800/80 border-zinc-200/80 dark:border-zinc-700/80'
            }`}
          >
            <button
              onClick={onOpenAccountPage}
              title="进入个人账号与安全页面（修改密码、换号、注销）"
              className="flex items-center gap-2 min-w-0 flex-1 text-left group"
            >
              <div className="w-8 h-8 rounded-lg bg-blue-600 text-white text-xs font-bold flex items-center justify-center shrink-0 shadow-sm">
                {(currentUser.username || 'U').slice(0, 1).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate group-hover:text-blue-600 dark:group-hover:text-blue-400">
                  {currentUser.username}
                </div>
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400 truncate">
                  {currentUser.email || '进入账号管理'}
                </div>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            </button>
            {onRequestLogout && (
              <button
                onClick={onRequestLogout}
                title="更换 / 退出当前账号（需二次确认）"
                className="p-1.5 rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-500/10 transition-colors shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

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

        {/* Status Card + 1-click Cloud Sync Button */}
        <div className="p-3 rounded-xl bg-white/80 dark:bg-zinc-800/70 border border-zinc-200/80 dark:border-zinc-700/70 shadow-sm space-y-1">
          <div className="flex items-center justify-between gap-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  hasApiKey ? 'bg-emerald-500' : 'bg-amber-400'
                }`}
              />
              <span className="truncate">
                {activeProviderName} · {hasApiKey ? 'Ready' : '待配置'}
              </span>
            </div>
            {onSyncAll && (
              <button
                disabled={syncing}
                onClick={onSyncAll}
                title="立即同步全部云端最新数据（文献、词库、历史与设置）"
                className="app-no-drag p-1 rounded-md text-zinc-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-500/10 disabled:opacity-50 transition-colors shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-blue-500' : ''}`} />
              </button>
            )}
          </div>
          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center justify-between">
            <span className="truncate">
              {serverMode === 'cloud' && currentUser
                ? `云同步 · @${currentUser.username}`
                : '本机模式'}
            </span>
            <span className="font-mono uppercase shrink-0">{dbType}</span>
          </div>
        </div>
      </div>
    </aside>
  );
};

/**
 * MoreView.tsx — 面向手机与平板竖屏的独立全页「更多 / 我的」中心
 *
 * 教学说明：
 * 替代原本局促的底部弹出抽屉，采用 Apple iOS / iPadOS 原生「设置 / 我的」分组卡片风格：
 * 1. 顶部个人账号总览卡片（头像、用户名、邮箱、一键同步云端、进入完整个人账号页）；
 * 2. 核心功能入口大卡片（翻译历史、费用统计、引擎与外观设置、个人账号与安全）；
 * 3. 外观深浅色快捷切换（自动云端同步）与 v0.2 版本号/检查更新；
 * 4. 底部安全退出按钮（严格走二次确认弹窗）。
 */
import React from 'react';
import {
  ChevronRight,
  Cloud,
  Coins,
  ListChecks,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  UserCog,
} from 'lucide-react';
import { AuthUser, NavTab, ThemeMode } from '../types';
import { APP_VERSION, hasNewerVersion } from '../version';

interface MoreViewProps {
  currentUser: AuthUser | null;
  paperCount: number;
  taskCount: number;
  glossaryCount: number;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  syncing: boolean;
  onSyncAll: () => Promise<void>;
  latestServerVersion?: string;
  checkingUpdate?: boolean;
  onCheckUpdate: () => Promise<void>;
  onSelectTab: (tab: NavTab) => void;
  onRequestLogout: () => void;
}

export const MoreView: React.FC<MoreViewProps> = ({
  currentUser,
  paperCount,
  taskCount,
  glossaryCount,
  themeMode,
  onChangeTheme,
  syncing,
  onSyncAll,
  latestServerVersion,
  checkingUpdate = false,
  onCheckUpdate,
  onSelectTab,
  onRequestLogout,
}) => {
  const updateAvailable = hasNewerVersion(latestServerVersion, APP_VERSION);

  const menuItems: {
    id: NavTab;
    title: string;
    desc: string;
    badge?: string;
    icon: React.ReactNode;
    iconBg: string;
  }[] = [
    {
      id: 'tasks',
      title: '翻译历史',
      desc: '查看全部 PDF 文献与文本快译缓存记录',
      badge: `${taskCount} 条`,
      icon: <ListChecks className="w-5 h-5" />,
      iconBg: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
    },
    {
      id: 'costs',
      title: '费用统计',
      desc: '按日与按模型汇总文献翻译、解析与快译消费',
      icon: <Coins className="w-5 h-5" />,
      iconBg: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    },
    {
      id: 'settings',
      title: '引擎与系统设置',
      desc: '大模型 API Key、8 套配色方案、全局字号与缓存管理',
      icon: <Settings className="w-5 h-5" />,
      iconBg: 'bg-purple-500/15 text-purple-600 dark:text-purple-400',
    },
    {
      id: 'account',
      title: '个人账号与安全',
      desc: '查看账号资料、修改登录密码、换号或永久注销',
      icon: <UserCog className="w-5 h-5" />,
      iconBg: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
    },
  ];

  const themeOptions: { mode: ThemeMode; label: string; icon: React.ReactNode }[] = [
    { mode: 'light', label: '浅色', icon: <Sun className="w-4 h-4" /> },
    { mode: 'dark', label: '深色', icon: <Moon className="w-4 h-4" /> },
    { mode: 'system', label: '跟随系统', icon: <Monitor className="w-4 h-4" /> },
  ];

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col app-canvas transition-colors duration-200">
      {/* 顶部标题栏 */}
      <header className="app-drag h-14 shrink-0 px-4 sm:px-6 flex items-center justify-between gap-3 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">更多</h1>
          <span className="text-xs font-mono text-zinc-400">v{APP_VERSION}</span>
        </div>

        <button
          disabled={syncing}
          onClick={onSyncAll}
          className="app-no-drag inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-sm disabled:opacity-60 transition-colors"
        >
          {syncing ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}
          <span>{syncing ? '同步中...' : '同步刷新'}</span>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="max-w-3xl mx-auto space-y-5 text-sm">
          {/* 顶部个人账号大卡片 */}
          {currentUser && (
            <button
              onClick={() => onSelectTab('account')}
              className="w-full text-left p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm hover:border-blue-400/70 transition-all flex items-center justify-between gap-4"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-14 h-14 rounded-2xl bg-blue-600 text-white font-bold text-xl flex items-center justify-center shrink-0 shadow-sm">
                  {(currentUser.username || 'U').slice(0, 1).toUpperCase()}
                </div>
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-base font-bold text-zinc-900 dark:text-zinc-100 truncate">
                      {currentUser.username}
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium">
                      <Cloud className="w-3 h-3" />
                      <span>云同步中</span>
                    </span>
                  </div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                    {currentUser.email || '点击查看与管理个人账号'}
                  </div>
                  <div className="text-[11px] text-zinc-400 font-mono">
                    {paperCount} 篇文献 · {glossaryCount} 条词库 · {taskCount} 条历史
                  </div>
                </div>
              </div>
              <ChevronRight className="w-5 h-5 text-zinc-400 shrink-0" />
            </button>
          )}

          {/* 核心功能列表 */}
          <section className="rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm divide-y divide-zinc-100 dark:divide-zinc-800 overflow-hidden">
            {menuItems.map((item) => (
              <button
                key={item.id}
                onClick={() => onSelectTab(item.id)}
                className="w-full px-4 sm:px-5 py-4 flex items-center justify-between gap-3 hover:bg-zinc-50 dark:hover:bg-zinc-800/60 transition-colors text-left"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${item.iconBg}`}
                  >
                    {item.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      {item.title}
                    </div>
                    <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                      {item.desc}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {item.badge && (
                    <span className="px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-xs font-mono text-zinc-500 dark:text-zinc-400">
                      {item.badge}
                    </span>
                  )}
                  <ChevronRight className="w-4 h-4 text-zinc-400" />
                </div>
              </button>
            ))}
          </section>

          {/* 快捷外观模式与版本更新检查 */}
          <section className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-4">
            <div className="space-y-2">
              <div className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                外观主题（全端自动同步）
              </div>
              <div className="grid grid-cols-3 gap-2">
                {themeOptions.map((opt) => {
                  const active = themeMode === opt.mode;
                  return (
                    <button
                      key={opt.mode}
                      onClick={() => onChangeTheme(opt.mode)}
                      className={`py-2.5 px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                        active
                          ? 'bg-blue-600 border-blue-600 text-white shadow-sm'
                          : 'bg-zinc-50 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200'
                      }`}
                    >
                      {opt.icon}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-3 border-t border-zinc-100 dark:border-zinc-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-zinc-500 dark:text-zinc-400">软件版本</span>
                <span className="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                  v{APP_VERSION}
                </span>
                {updateAvailable && latestServerVersion && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium">
                    有新版 v{latestServerVersion}
                  </span>
                )}
              </div>
              <button
                disabled={checkingUpdate}
                onClick={onCheckUpdate}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 disabled:opacity-60"
              >
                {checkingUpdate ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>检查更新</span>
              </button>
            </div>
          </section>

          {/* 退出账号按钮（触发二次确认） */}
          {currentUser && (
            <button
              onClick={onRequestLogout}
              className="w-full py-3 rounded-2xl bg-white dark:bg-zinc-900 border border-red-200/80 dark:border-red-900/50 text-red-600 dark:text-red-400 text-sm font-semibold shadow-sm hover:bg-red-500/5 inline-flex items-center justify-center gap-2 transition-colors"
            >
              <LogOut className="w-4 h-4" />
              <span>更换 / 退出当前账号</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

/**
 * MobileNav.tsx — 面向 iPhone 17 Pro Max 与 vivo Pad 6 Pro 竖屏的原生底部 5-Tab 导航栏
 *
 * 教学说明：
 * 1. 大屏桌面端（MacBook Air 13.3"、Windows 与 vivo Pad 6 Pro 13.3" 横屏，宽度 >= 1024px）自动隐藏本组件；
 * 2. 手机与平板竖屏（< 1024px）展示原生 5-Tab 栏：文献库 / 文献翻译 / 文本快译 / 词库 / 更多；
 * 3. 点击「更多」直接切换到独立完整的 MoreView 整页，彻底告别别扭的半屏弹窗抽屉！
 */
import React from 'react';
import {
  BookOpen,
  FolderKanban,
  Languages,
  LayoutGrid,
  MessageSquareText,
} from 'lucide-react';
import { NavTab } from '../types';

interface MobileNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  libraryCount: number;
}

export const MobileNav: React.FC<MobileNavProps> = ({
  activeTab,
  onSelectTab,
  libraryCount,
}) => {
  const isMoreSection =
    activeTab === 'more' ||
    activeTab === 'tasks' ||
    activeTab === 'costs' ||
    activeTab === 'settings' ||
    activeTab === 'account';

  const tabs: {
    id: NavTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    active: boolean;
  }[] = [
    {
      id: 'library',
      label: '文献库',
      icon: <FolderKanban className="w-5 h-5" />,
      badge: libraryCount,
      active: activeTab === 'library',
    },
    {
      id: 'workspace',
      label: '文献翻译',
      icon: <Languages className="w-5 h-5" />,
      active: activeTab === 'workspace',
    },
    {
      id: 'text_translate',
      label: '文本快译',
      icon: <MessageSquareText className="w-5 h-5" />,
      active: activeTab === 'text_translate',
    },
    {
      id: 'glossary',
      label: '词库',
      icon: <BookOpen className="w-5 h-5" />,
      active: activeTab === 'glossary',
    },
    {
      id: 'more',
      label: '更多',
      icon: <LayoutGrid className="w-5 h-5" />,
      active: isMoreSection,
    },
  ];

  return (
    <nav className="lg:hidden shrink-0 border-t border-zinc-200/80 dark:border-zinc-800 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl safe-bottom select-none">
      <div className="grid grid-cols-5 h-16">
        {tabs.map((item) => (
          <button
            key={item.id}
            onClick={() => onSelectTab(item.id)}
            className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium transition-colors ${
              item.active
                ? 'text-blue-600 dark:text-blue-400'
                : 'text-zinc-500 dark:text-zinc-400'
            }`}
          >
            <span className="relative">
              {item.icon}
              {item.badge !== undefined && item.badge > 0 && (
                <span className="absolute -top-1 -right-2.5 px-1 min-w-[16px] h-4 rounded-full bg-blue-600 text-white text-[9px] font-mono flex items-center justify-center">
                  {item.badge > 99 ? '99+' : item.badge}
                </span>
              )}
            </span>
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
};

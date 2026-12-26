/**
 * LibraryView.tsx — 轻量级两栏 macOS 文献管理库
 *
 * 教学说明：
 * 结合用户实际使用习惯重构为清爽的「左栏文件夹 + 右栏宽敞文献列表」两栏结构：
 * 1. **移动文献到文件夹（双通道）**：每篇文献卡片上都有直接可见的「📁 移动文件夹」下拉框（一点即移动），
 *    同时也支持把文献卡片直接拖拽到左侧任意文件夹（使用 React Ref + text/plain，彻底兼容 Electron 拖拽）；
 * 2. **原地重命名 & 原地写备注**：无需切面板，点击标题旁的铅笔即可就地改名，点击「添加/编辑备注」即可就地写笔记并保存；
 * 3. **鼠标悬停浮窗简介（Quick Look Tooltip）**：鼠标移到文献上时浮现毛玻璃简介卡（自动展示论文解析的 TL;DR、
 *    主要贡献与 CCF 等级），鼠标移开立刻消失，不占用主画面空间；
 * 4. **系统应用外部打开**：去掉冗余的内嵌预览栏，直接提供「打开译文」「打开原文」按钮，
 *    调用 macOS `shell.openPath()` 用「预览 Preview」或你默认的 PDF 阅读器直接打开，同时保留「工作台」一键跳转。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AppWindow,
  Award,
  BookOpen,
  Calendar,
  Check,
  Cloud,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Inbox,
  Info,
  LayoutGrid,
  List,
  Loader2,
  Pencil,
  Plus,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  Star,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { FolderColor, PaperFolder, TranslationTask } from '../types';
import { api, isElectronEnv } from '../api/client';
import { openOrShareRemoteFile } from '../utils/nativeBridge';
import { getCcfBadgeStyle } from './PaperAnalysisPanel';

interface LibraryViewProps {
  tasks: TranslationTask[];
  folders: PaperFolder[];
  isCloudMode?: boolean;
  autoCleanPdfCache: boolean;
  cacheRetentionDays: number;
  onToggleAutoCleanPdf: (enabled: boolean) => Promise<void>;
  onImportPdfToFolder: (folderId: string | null) => void;
  onOpenTask: (task: TranslationTask, initialMode?: 'bilingual' | 'zh' | 'analysis') => void;
  onUpdateTaskMeta: (
    taskId: string,
    patch: {
      title?: string;
      folderId?: string;
      isStarred?: boolean;
      keepForever?: boolean;
      tags?: string[];
      userNote?: string;
    }
  ) => Promise<void>;
  onTriggerAnalysis: (taskId: string) => Promise<void>;
  onDeleteTask: (taskId: string) => void;
  onCreateFolder: (name: string, color: FolderColor) => Promise<void>;
  onUpdateFolder: (folderId: string, name: string, color: FolderColor) => Promise<void>;
  onDeleteFolder: (folderId: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

type SmartViewId = '__all__' | '__starred__' | '__unfiled__' | '__ccf_a__';
type SortMode = 'newest' | 'ccf' | 'name';

const FOLDER_COLORS: { id: FolderColor; dot: string; icon: string; pill: string }[] = [
  {
    id: 'blue',
    dot: 'bg-sky-500',
    icon: 'text-sky-500',
    pill: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  },
  {
    id: 'purple',
    dot: 'bg-purple-500',
    icon: 'text-purple-500',
    pill: 'bg-purple-500/15 text-purple-700 dark:text-purple-300',
  },
  {
    id: 'emerald',
    dot: 'bg-emerald-500',
    icon: 'text-emerald-500',
    pill: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  {
    id: 'amber',
    dot: 'bg-amber-500',
    icon: 'text-amber-500',
    pill: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  },
  {
    id: 'rose',
    dot: 'bg-rose-500',
    icon: 'text-rose-500',
    pill: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  },
  {
    id: 'teal',
    dot: 'bg-teal-500',
    icon: 'text-teal-500',
    pill: 'bg-teal-500/15 text-teal-700 dark:text-teal-300',
  },
];

function getColorStyle(color?: FolderColor) {
  return FOLDER_COLORS.find((c) => c.id === color) || FOLDER_COLORS[0];
}

function getCcfWeight(rank?: string): number {
  if (!rank) return 99;
  const r = rank.toUpperCase();
  if (r.includes('A')) return 1;
  if (r.includes('B')) return 2;
  if (r.includes('C')) return 3;
  return 50;
}

const OPEN_WITH_APP_STORAGE_KEY = 'scholarflow:openWithAppPath';
const CUSTOM_PDF_APPS_STORAGE_KEY = 'scholarflow:customPdfApps';

export const LibraryView: React.FC<LibraryViewProps> = ({
  tasks,
  folders,
  isCloudMode = false,
  autoCleanPdfCache,
  cacheRetentionDays,
  onToggleAutoCleanPdf,
  onImportPdfToFolder,
  onOpenTask,
  onUpdateTaskMeta,
  onTriggerAnalysis,
  onDeleteTask,
  onCreateFolder,
  onUpdateFolder,
  onDeleteFolder,
  onNotify,
}) => {
  const [selectedFolder, setSelectedFolder] = useState<string>('__all__');
  const [search, setSearch] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('newest');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');

  // 外部打开方式（自动扫描本机 WPS / Adobe Acrobat / 预览 等，也支持自选任意 .app）
  const [detectedApps, setDetectedApps] = useState<{ name: string; path: string }[]>([]);
  const [customApps, setCustomApps] = useState<{ name: string; path: string }[]>(() => {
    try {
      const raw = localStorage.getItem(CUSTOM_PDF_APPS_STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [selectedAppPath, setSelectedAppPath] = useState<string>(
    () => localStorage.getItem(OPEN_WITH_APP_STORAGE_KEY) || ''
  );

  useEffect(() => {
    window.scholarflow
      ?.listPdfApps()
      .then((apps) => setDetectedApps(apps || []))
      .catch(() => {});
  }, []);

  const allPdfApps = useMemo(() => {
    const map = new Map<string, { name: string; path: string }>();
    for (const a of detectedApps) map.set(a.path, a);
    for (const a of customApps) map.set(a.path, a);
    return Array.from(map.values());
  }, [detectedApps, customApps]);

  const handleSelectOpenWithApp = async (val: string) => {
    if (val === '__pick_custom__') {
      if (!window.scholarflow?.pickExternalApp) {
        onNotify('请在桌面端应用中使用应用选择器');
        return;
      }
      const picked = await window.scholarflow.pickExternalApp();
      if (!picked) return;
      const nextCustom = [
        ...customApps.filter((x) => x.path !== picked.path),
        picked,
      ];
      setCustomApps(nextCustom);
      localStorage.setItem(CUSTOM_PDF_APPS_STORAGE_KEY, JSON.stringify(nextCustom));
      setSelectedAppPath(picked.path);
      localStorage.setItem(OPEN_WITH_APP_STORAGE_KEY, picked.path);
      onNotify(`已添加并切换文献打开方式为：${picked.name}`);
      return;
    }
    setSelectedAppPath(val);
    localStorage.setItem(OPEN_WITH_APP_STORAGE_KEY, val);
    const chosenName =
      !val ? '系统默认应用' : allPdfApps.find((a) => a.path === val)?.name || val;
    onNotify(`文献打开方式已切换为：${chosenName}`);
  };

  // 新建 / 重命名文件夹状态
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState<FolderColor>('blue');
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState('');

  // 原地重命名文献 & 原地编辑备注状态
  const [renamingTaskId, setRenamingTaskId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [editingNoteTaskId, setEditingNoteTaskId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  // 拖拽状态（用 Ref 兜底保存 taskId，彻底避免 macOS Electron 下 dataTransfer.getData 返回空的问题）
  const draggingTaskIdRef = useRef<string | null>(null);
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);

  // 触控设备（vivo Pad 6 Pro 13.3" / iPhone 17 Pro Max）与点击查看用的文献简介抽屉弹窗
  const [summarySheetTask, setSummarySheetTask] = useState<TranslationTask | null>(null);
  const isDesktopElectron = isElectronEnv();
  const canUseLocalExternalApp = !isCloudMode && isDesktopElectron;

  // 鼠标悬停浮窗简介状态（支持把鼠标平滑移入浮窗内部滚动阅读长简介，移开后自动消失）
  const [hoveredPreview, setHoveredPreview] = useState<{
    task: TranslationTask;
    x: number;
    y: number;
    placeAbove: boolean;
  } | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);

  const cancelHoverClose = () => {
    if (hoverCloseTimerRef.current) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  };

  const scheduleHoverClose = () => {
    cancelHoverClose();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setHoveredPreview(null);
    }, 180);
  };

  const folderMap = useMemo(() => {
    const map = new Map<string, PaperFolder>();
    folders.forEach((f) => map.set(f.id, f));
    return map;
  }, [folders]);

  const visibleTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = tasks.filter((t) => {
      if (selectedFolder === '__starred__' && !t.isStarred) return false;
      if (selectedFolder === '__unfiled__' && t.folderId) return false;
      if (
        selectedFolder === '__ccf_a__' &&
        !(t.analysis?.ccfRating?.rank || '').toUpperCase().includes('A')
      ) {
        return false;
      }
      if (
        selectedFolder !== '__all__' &&
        selectedFolder !== '__starred__' &&
        selectedFolder !== '__unfiled__' &&
        selectedFolder !== '__ccf_a__' &&
        t.folderId !== selectedFolder
      ) {
        return false;
      }

      if (!q) return true;
      const hay = [
        t.fileName,
        t.domain,
        t.createdAt,
        t.analysis?.title,
        t.analysis?.titleEn,
        t.analysis?.authors,
        t.analysis?.detectedVenue,
        t.analysis?.ccfRating?.rank,
        t.analysis?.tldr,
        t.userNote,
        ...(t.tags || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    const sorted = [...filtered];
    if (sortMode === 'ccf') {
      sorted.sort((a, b) => {
        const diff =
          getCcfWeight(a.analysis?.ccfRating?.rank) - getCcfWeight(b.analysis?.ccfRating?.rank);
        return diff !== 0 ? diff : (b.createdAt || '').localeCompare(a.createdAt || '');
      });
    } else if (sortMode === 'name') {
      sorted.sort((a, b) => a.fileName.localeCompare(b.fileName, 'zh-CN'));
    }
    return sorted;
  }, [tasks, selectedFolder, search, sortMode]);

  const counts = useMemo(() => {
    const folderCounts: Record<string, number> = {};
    let starred = 0;
    let unfiled = 0;
    let ccfA = 0;
    for (const t of tasks) {
      if (t.isStarred) starred++;
      if (!t.folderId) unfiled++;
      else folderCounts[t.folderId] = (folderCounts[t.folderId] || 0) + 1;
      if ((t.analysis?.ccfRating?.rank || '').toUpperCase().includes('A')) ccfA++;
    }
    return { total: tasks.length, starred, unfiled, ccfA, folderCounts };
  }, [tasks]);

  const activeFolderLabel = useMemo(() => {
    if (selectedFolder === '__all__') return '全部文献';
    if (selectedFolder === '__starred__') return '星标收藏';
    if (selectedFolder === '__unfiled__') return '未归类文献';
    if (selectedFolder === '__ccf_a__') return 'CCF-A 顶会顶刊';
    return folderMap.get(selectedFolder)?.name || '全部文献';
  }, [selectedFolder, folderMap]);

  const currentCustomFolderId = selectedFolder.startsWith('__') ? null : selectedFolder;

  const handleCreateFolderSubmit = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      onNotify('请输入文件夹名称');
      return;
    }
    await onCreateFolder(trimmed, newFolderColor);
    setNewFolderName('');
    setCreatingFolder(false);
  };

  const handleMoveToFolder = async (taskId: string, targetFolderId: string) => {
    const normalized = targetFolderId === '__unfiled__' ? '' : targetFolderId;
    await onUpdateTaskMeta(taskId, { folderId: normalized });
    const folderTitle = !normalized
      ? '未归类'
      : folderMap.get(normalized)?.name || '目标文件夹';
    onNotify(`已将文献移动到「${folderTitle}」`);
  };

  const handleFolderDrop = async (e: React.DragEvent, targetFolderId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverFolderId(null);
    const taskId = draggingTaskIdRef.current || e.dataTransfer.getData('text/plain');
    draggingTaskIdRef.current = null;
    setDraggingTaskId(null);
    if (!taskId) return;
    await handleMoveToFolder(taskId, targetFolderId);
  };

  const handleOpenExternal = async (
    task: TranslationTask,
    kind: 'translated' | 'original' | 'analysis',
    label: string,
    useSelectedApp = true
  ) => {
    const targetPath =
      kind === 'translated'
        ? task.outputMonoPath || task.outputDualPath
        : kind === 'original'
          ? task.filePath
          : task.analysis?.markdownPath;

    // 1. Mac 本地单机模式下，直接用所选系统应用（WPS / Adobe / 预览）打开本机文件
    if (canUseLocalExternalApp && targetPath && window.scholarflow?.openExternalPath) {
      const appPath = useSelectedApp && selectedAppPath ? selectedAppPath : null;
      const res = await window.scholarflow.openExternalPath(targetPath, appPath);
      if (!res.ok) {
        onNotify(`打开${label}失败：${res.error || '文件不存在或已被移动'}`);
      }
      return;
    }

    // 2. 桌面端（Windows / Mac）云端模式：优先读本机缓存秒开（0 流量、不走浏览器卡顿）；首次自动缓存到本地后用所选阅读器（WPS/Adobe/预览/系统默认）打开
    let url = '';
    let ext: '.pdf' | '.md' = '.pdf';
    let fileTitle = task.analysis?.title || task.fileName || '文献';
    const cacheKey = `${task.id}_${kind}`;
    if (kind === 'translated') {
      if (!task.outputMonoPath && !task.outputDualPath) {
        onNotify(`暂无可打开的${label}文件`);
        return;
      }
      url = api.getTaskPdfUrl(task.id, task.outputMonoPath ? 'mono' : 'dual');
      fileTitle = `${fileTitle.replace(/\.pdf$/i, '')}_中文译文.pdf`;
    } else if (kind === 'original') {
      url = api.getTaskPdfUrl(task.id, 'original');
      fileTitle = `${fileTitle.replace(/\.pdf$/i, '')}_原文.pdf`;
    } else {
      if (!task.analysis?.markdown && !task.analysis?.markdownPath) {
        onNotify(`暂无可打开的${label}文件`);
        return;
      }
      url = api.getTaskAnalysisMdUrl(task.id);
      ext = '.md';
      fileTitle = `${fileTitle.replace(/\.pdf$/i, '')}_论文解析.md`;
    }

    if (isDesktopElectron && window.scholarflow?.downloadAndOpenRemote) {
      const appPath = useSelectedApp && selectedAppPath ? selectedAppPath : null;
      onNotify(`正在检查本机缓存并打开${label}...`);
      const res = await window.scholarflow.downloadAndOpenRemote(url, fileTitle, cacheKey, appPath);
      if (!res.ok) {
        onNotify(`打开${label}失败：${res.error || '请检查网络或重试'}`);
      } else if (res.fromCache) {
        onNotify(`已从本机缓存秒开${label}（零服务器流量）`);
      } else {
        onNotify(`已下载并缓存到本机，正在用本地阅读器打开${label}`);
      }
      return;
    }

    // 3. 移动端（vivo Pad / iPhone）：同样优先读本机缓存秒开，首次自动落盘
    await openOrShareRemoteFile(url, fileTitle, ext, onNotify, cacheKey);
  };

  const handleSubmitRename = async (taskId: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      onNotify('文献名称不能为空');
      return;
    }
    await onUpdateTaskMeta(taskId, { title: trimmed });
    setRenamingTaskId(null);
  };

  const handleSubmitNote = async (taskId: string) => {
    await onUpdateTaskMeta(taskId, { userNote: noteDraft.trim() });
    setEditingNoteTaskId(null);
    onNotify('已保存文献备注');
  };

  /** 计算鼠标悬停简介浮窗位置：仅在带鼠标悬停能力的设备触发，防触控设备误弹 */
  const handleShowHoverCard = (e: React.MouseEvent<HTMLElement>, task: TranslationTask) => {
    if (typeof window !== 'undefined' && !window.matchMedia('(hover: hover)').matches) {
      return;
    }
    cancelHoverClose();
    if (renamingTaskId === task.id || editingNoteTaskId === task.id || draggingTaskId) {
      setHoveredPreview(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const cardWidth = 460;
    const x = Math.min(Math.max(16, rect.left + 24), window.innerWidth - cardWidth - 20);
    const spaceBelow = window.innerHeight - rect.bottom;
    const placeAbove = spaceBelow < 320 && rect.top > 320;
    const y = placeAbove ? rect.top - 4 : rect.bottom + 4;
    setHoveredPreview({ task, x, y, placeAbove });
  };

  return (
    <div className="flex-1 min-w-0 h-full flex app-canvas overflow-hidden relative transition-colors duration-200">
      {/* ==================== 左栏：文件夹目录树（Mac 与 vivo Pad 6 Pro 13.3" 始终侧栏展示，iPhone 折叠为顶部滑动条） ==================== */}
      <aside className="hidden md:flex w-56 xl:w-64 shrink-0 h-full flex-col border-r border-zinc-200/80 dark:border-zinc-800 bg-white/75 dark:bg-zinc-900/75 select-none">
        <div className="app-drag h-14 shrink-0 px-4 flex items-center justify-between border-b border-zinc-200/70 dark:border-zinc-800">
          <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">文献文件夹</span>
          <button
            onClick={() => setCreatingFolder((v) => !v)}
            title="新建文件夹"
            className="app-no-drag p-1.5 rounded-lg text-zinc-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
          >
            <FolderPlus className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
          {/* 智能分组 */}
          <div className="space-y-0.5">
            <div className="px-2.5 py-1 text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
              智能视图
            </div>
            {(
              [
                {
                  id: '__all__' as SmartViewId,
                  label: '全部文献',
                  count: counts.total,
                  icon: <BookOpen className="w-4 h-4 text-blue-500" />,
                },
                {
                  id: '__starred__' as SmartViewId,
                  label: '星标收藏',
                  count: counts.starred,
                  icon: <Star className="w-4 h-4 text-amber-500" />,
                },
                {
                  id: '__ccf_a__' as SmartViewId,
                  label: 'CCF-A 顶会顶刊',
                  count: counts.ccfA,
                  icon: <Award className="w-4 h-4 text-rose-500" />,
                },
                {
                  id: '__unfiled__' as SmartViewId,
                  label: '未归类',
                  count: counts.unfiled,
                  icon: <Inbox className="w-4 h-4 text-zinc-400" />,
                  droppable: true,
                },
              ] as const
            ).map((item) => {
              const active = selectedFolder === item.id;
              const isDropTarget = dragOverFolderId === item.id;
              const showDropHint = 'droppable' in item && Boolean(draggingTaskId);
              return (
                <button
                  key={item.id}
                  onClick={() => setSelectedFolder(item.id)}
                  onDragOver={
                    'droppable' in item
                      ? (e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          setDragOverFolderId(item.id);
                        }
                      : undefined
                  }
                  onDragLeave={() => setDragOverFolderId(null)}
                  onDrop={
                    'droppable' in item ? (e) => handleFolderDrop(e, item.id) : undefined
                  }
                  className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-all ${
                    isDropTarget
                      ? 'bg-blue-600 text-white shadow-sm'
                      : showDropHint
                        ? 'border border-dashed border-blue-400/70 bg-blue-500/5 text-zinc-700 dark:text-zinc-200'
                        : active
                          ? 'bg-blue-500/15 text-blue-600 dark:text-blue-400'
                          : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                  <span className="ml-auto font-mono text-[11px] opacity-75">{item.count}</span>
                </button>
              );
            })}
          </div>

          {/* 自定义文件夹列表 */}
          <div className="space-y-1">
            <div className="px-2.5 py-1 flex items-center justify-between">
              <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
                我的文件夹
              </span>
              <button
                onClick={() => setCreatingFolder(true)}
                className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline"
              >
                + 新建
              </button>
            </div>

            {creatingFolder && (
              <div className="p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/90 border border-zinc-200 dark:border-zinc-700 space-y-2">
                <input
                  autoFocus
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCreateFolderSubmit();
                    if (e.key === 'Escape') setCreatingFolder(false);
                  }}
                  placeholder="如：差分隐私 / 金融反洗钱"
                  className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    {FOLDER_COLORS.map((c) => (
                      <button
                        key={c.id}
                        onClick={() => setNewFolderColor(c.id)}
                        className={`w-4 h-4 rounded-full ${c.dot} ${
                          newFolderColor === c.id
                            ? 'ring-2 ring-offset-1 ring-zinc-500 dark:ring-offset-zinc-800'
                            : 'opacity-65 hover:opacity-100'
                        }`}
                      />
                    ))}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setCreatingFolder(false)}
                      className="px-2 py-1 rounded text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    >
                      取消
                    </button>
                    <button
                      onClick={handleCreateFolderSubmit}
                      className="px-2 py-1 rounded bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-500"
                    >
                      创建
                    </button>
                  </div>
                </div>
              </div>
            )}

            {folders.length === 0 && !creatingFolder ? (
              <div className="px-2.5 py-3 text-[11px] text-zinc-400 leading-5">
                点右上角「+」创建研究方向文件夹，可直接用卡片上的下拉框或拖拽把文献移进去。
              </div>
            ) : (
              folders.map((folder) => {
                const active = selectedFolder === folder.id;
                const isEditing = editingFolderId === folder.id;
                const isDropTarget = dragOverFolderId === folder.id;
                const showDropHint = Boolean(draggingTaskId);
                const style = getColorStyle(folder.color);

                return (
                  <div
                    key={folder.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      setDragOverFolderId(folder.id);
                    }}
                    onDragLeave={() => setDragOverFolderId(null)}
                    onDrop={(e) => handleFolderDrop(e, folder.id)}
                    className={`group flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-all ${
                      isDropTarget
                        ? 'bg-blue-600 text-white shadow-sm'
                        : showDropHint
                          ? 'border border-dashed border-blue-400/70 bg-blue-500/5 text-zinc-700 dark:text-zinc-200'
                          : active
                            ? 'bg-blue-500/15 text-blue-600 dark:text-blue-400'
                            : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70'
                    }`}
                  >
                    {isEditing ? (
                      <div className="flex items-center gap-1 flex-1 min-w-0">
                        <input
                          autoFocus
                          value={editingFolderName}
                          onChange={(e) => setEditingFolderName(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === 'Enter' && editingFolderName.trim()) {
                              await onUpdateFolder(folder.id, editingFolderName.trim(), folder.color);
                              setEditingFolderId(null);
                            }
                            if (e.key === 'Escape') setEditingFolderId(null);
                          }}
                          className="flex-1 min-w-0 px-1.5 py-0.5 rounded bg-white dark:bg-zinc-900 border border-blue-500 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none"
                        />
                        <button
                          onClick={async () => {
                            if (editingFolderName.trim()) {
                              await onUpdateFolder(folder.id, editingFolderName.trim(), folder.color);
                            }
                            setEditingFolderId(null);
                          }}
                          className="text-blue-600"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          onClick={() => setSelectedFolder(folder.id)}
                          className="flex items-center gap-2 flex-1 min-w-0 text-left"
                        >
                          {active ? (
                            <FolderOpen
                              className={`w-4 h-4 shrink-0 ${isDropTarget ? 'text-white' : style.icon}`}
                            />
                          ) : (
                            <Folder
                              className={`w-4 h-4 shrink-0 ${isDropTarget ? 'text-white' : style.icon}`}
                            />
                          )}
                          <span className="truncate">{folder.name}</span>
                        </button>

                        <div className="hidden group-hover:flex items-center gap-0.5">
                          <button
                            onClick={() => {
                              setEditingFolderId(folder.id);
                              setEditingFolderName(folder.name);
                            }}
                            title="重命名文件夹"
                            className="p-0.5 rounded hover:bg-zinc-300/60 dark:hover:bg-zinc-700 text-zinc-500"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            onClick={async () => {
                              await onDeleteFolder(folder.id);
                              if (selectedFolder === folder.id) setSelectedFolder('__all__');
                            }}
                            title="删除文件夹（不会删除里面的文献）"
                            className="p-0.5 rounded hover:bg-red-500/15 text-zinc-400 hover:text-red-500"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>

                        <span className="group-hover:hidden font-mono text-[11px] opacity-75">
                          {counts.folderCounts[folder.id] || 0}
                        </span>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="p-3 border-t border-zinc-200/70 dark:border-zinc-800 text-[11px] text-zinc-400 leading-4">
          拖动文献卡片到文件夹，或点卡片上的「📁 移动」即可归档
        </div>
      </aside>

      {/* ==================== 右侧主区：宽敞的文献管理列表 ==================== */}
      <section className="flex-1 min-w-0 h-full flex flex-col">
        {/* 顶部工具栏 */}
        <header className="app-drag min-h-[3.5rem] shrink-0 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 truncate">
              {activeFolderLabel}
            </h1>
            <span className="text-xs font-mono text-zinc-400 shrink-0">
              {visibleTasks.length} 篇
            </span>
            <span className="hidden xl:inline text-xs text-zinc-400">
              · 悬停或点「简介」查看论文速览
            </span>
          </div>

          <div className="app-no-drag flex items-center gap-1.5 sm:gap-2 flex-wrap">
            {/* 文献自动清理全局直控开关：一键切换「不自动清理」或按保留期清理 */}
            <button
              onClick={() => onToggleAutoCleanPdf(!autoCleanPdfCache)}
              title={
                autoCleanPdfCache
                  ? `当前已开启：超过 ${cacheRetentionDays} 天的未保护译文会自动清理。点击可改为「文献不自动清理」`
                  : '当前已保护：所有翻译后的 PDF 文献均不会自动清理。点击可开启到期自动清理'
              }
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                autoCleanPdfCache
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
                  : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
              }`}
            >
              {autoCleanPdfCache ? (
                <>
                  <Shield className="w-3.5 h-3.5" />
                  <span>
                    {cacheRetentionDays > 0 ? `${cacheRetentionDays}天自动清理` : '自动清理已开'}
                  </span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>文献不自动清理</span>
                </>
              )}
            </button>

            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="px-2 sm:px-2.5 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700 text-xs text-zinc-700 dark:text-zinc-200"
            >
              <option value="newest">最新添加</option>
              <option value="ccf">CCF 优先</option>
              <option value="name">按名称</option>
            </select>

            <div className="hidden sm:inline-flex p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700">
              <button
                onClick={() => setViewMode('list')}
                title="列表视图"
                className={`p-1.5 rounded-md ${
                  viewMode === 'list'
                    ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'
                }`}
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setViewMode('grid')}
                title="卡片网格视图"
                className={`p-1.5 rounded-md ${
                  viewMode === 'grid'
                    ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              onClick={() => onImportPdfToFolder(currentCustomFolderId)}
              className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>导入文献</span>
            </button>
          </div>
        </header>

        {/* 手机端横向文件夹快捷切换栏（仅 < 768px 显示，iPhone 17 Pro Max 单手流畅切换） */}
        <div className="md:hidden px-4 py-2 bg-white/75 dark:bg-zinc-900/75 border-b border-zinc-200/70 dark:border-zinc-800 space-y-2">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            {[
              { id: '__all__', label: `全部 (${counts.total})` },
              { id: '__starred__', label: `★ 星标 (${counts.starred})` },
              { id: '__ccf_a__', label: `CCF-A (${counts.ccfA})` },
              { id: '__unfiled__', label: `未归类 (${counts.unfiled})` },
              ...folders.map((f) => ({
                id: f.id,
                label: `📁 ${f.name} (${counts.folderCounts[f.id] || 0})`,
              })),
            ].map((pill) => {
              const active = selectedFolder === pill.id;
              return (
                <button
                  key={pill.id}
                  onClick={() => setSelectedFolder(pill.id)}
                  className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                    active
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
            <button
              onClick={() => setCreatingFolder((v) => !v)}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium bg-blue-500/10 text-blue-600 dark:text-blue-400"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>新建</span>
            </button>
          </div>
          {creatingFolder && (
            <div className="flex items-center gap-2 pt-1">
              <input
                autoFocus
                type="text"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreateFolderSubmit();
                  if (e.key === 'Escape') setCreatingFolder(false);
                }}
                placeholder="输入新文件夹名称..."
                className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-xs"
              />
              <button
                onClick={handleCreateFolderSubmit}
                className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium"
              >
                创建
              </button>
            </div>
          )}
        </div>

        {/* 搜索条 + 文献外部打开方式选择 */}
        <div className="px-4 sm:px-6 py-2.5 sm:py-3 bg-white/50 dark:bg-zinc-900/40 border-b border-zinc-200/70 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[200px] max-w-xl">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索论文标题、中文简介、个人备注、期刊或 CCF 等级..."
              className="w-full pl-8 pr-3 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            />
          </div>

          {isDesktopElectron ? (
            /* 桌面端（Windows / Mac）均提供独立「打开方式」与「直达本机缓存文件夹」按钮 */
            <div className="flex items-center gap-2 flex-wrap">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs shadow-sm">
                <AppWindow className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span className="text-zinc-500 dark:text-zinc-400 shrink-0">PDF 打开方式：</span>
                <select
                  value={selectedAppPath}
                  onChange={(e) => handleSelectOpenWithApp(e.target.value)}
                  className="bg-transparent text-zinc-900 dark:text-zinc-100 font-semibold focus:outline-none cursor-pointer"
                >
                  <option value="">系统默认应用</option>
                  {allPdfApps.map((appItem) => (
                    <option key={appItem.path} value={appItem.path}>
                      {appItem.name}
                    </option>
                  ))}
                  <option value="__pick_custom__">＋ 选择其他应用 (如 Adobe / WPS)...</option>
                </select>
              </div>
              <button
                type="button"
                onClick={async () => {
                  const res = await window.scholarflow?.openLocalPaperCacheDir?.();
                  if (res && !res.ok) {
                    onNotify(`打开本机缓存目录失败：${res.error || ''}`);
                  }
                }}
                title="打开本机已缓存的 PDF 文献文件夹（可自由查看、复制或删除本地副本，不影响云端）"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-xs font-medium text-emerald-700 dark:text-emerald-300 transition-colors"
              >
                <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                <span>本机文献缓存</span>
              </button>
            </div>
          ) : (
            <div className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-500/10 border border-blue-500/25 text-xs text-blue-700 dark:text-blue-300">
              <Cloud className="w-3.5 h-3.5 shrink-0" />
              <span>云端同步 · 首次打开自动缓存本机，再次点击零流量秒开</span>
            </div>
          )}
        </div>

        {/* 文献列表 / 网格主体 */}
        <div
          className="flex-1 overflow-y-auto p-4 sm:p-6"
          onScroll={() => setHoveredPreview(null)}
        >
          {visibleTasks.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-zinc-400 space-y-2.5 p-8">
              <FolderOpen className="w-10 h-10 text-zinc-300 dark:text-zinc-700" />
              <p className="text-sm font-medium text-zinc-500 dark:text-zinc-400">
                当前文件夹暂无文献
              </p>
              <p className="text-xs max-w-sm">
                点击右上角「导入文献」直接放入此文件夹，或切到「全部文献」把已有文献移进来
              </p>
            </div>
          ) : (
            <div
              className={
                viewMode === 'grid'
                  ? 'grid grid-cols-1 xl:grid-cols-2 gap-4'
                  : 'space-y-3 max-w-5xl'
              }
            >
              {visibleTasks.map((task) => {
                const isRenaming = renamingTaskId === task.id;
                const isEditingNote = editingNoteTaskId === task.id;
                const folder = task.folderId ? folderMap.get(task.folderId) : undefined;
                const folderStyle = folder ? getColorStyle(folder.color) : null;
                const ccfRank = task.analysis?.ccfRating?.rank;
                const venueLabel =
                  task.analysis?.ccfRating?.venueAbbr ||
                  task.analysis?.venueAbbr ||
                  task.analysis?.detectedVenue;
                const translatedPath = task.outputMonoPath || task.outputDualPath;

                return (
                  <div
                    key={task.id}
                    draggable={!isRenaming && !isEditingNote}
                    onDragStart={(e) => {
                      draggingTaskIdRef.current = task.id;
                      setDraggingTaskId(task.id);
                      setHoveredPreview(null);
                      e.dataTransfer.setData('text/plain', task.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => {
                      draggingTaskIdRef.current = null;
                      setDraggingTaskId(null);
                      setDragOverFolderId(null);
                    }}
                    onMouseEnter={(e) => handleShowHoverCard(e, task)}
                    onMouseLeave={scheduleHoverClose}
                    className={`p-4 rounded-2xl bg-white dark:bg-zinc-900 border transition-all space-y-3 shadow-sm ${
                      draggingTaskId === task.id
                        ? 'opacity-50 border-blue-500 border-dashed'
                        : 'border-zinc-200/90 dark:border-zinc-800 hover:border-blue-400/70 dark:hover:border-blue-500/60'
                    }`}
                  >
                    {/* 第一行：拖拽手柄 + 文献名称（支持原地重命名）+ 星标 + 右侧快捷打开操作 */}
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <span
                          title="按住拖到左侧文件夹"
                          className="mt-0.5 text-zinc-300 dark:text-zinc-600 cursor-grab active:cursor-grabbing shrink-0"
                        >
                          <GripVertical className="w-4 h-4" />
                        </span>

                        <div className="min-w-0 flex-1 space-y-1">
                          {isRenaming ? (
                            <div className="flex items-center gap-1.5 max-w-xl">
                              <input
                                autoFocus
                                type="text"
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') handleSubmitRename(task.id);
                                  if (e.key === 'Escape') setRenamingTaskId(null);
                                }}
                                className="flex-1 px-2.5 py-1 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-blue-500 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none"
                              />
                              <button
                                onClick={() => handleSubmitRename(task.id)}
                                className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                              >
                                保存
                              </button>
                              <button
                                onClick={() => setRenamingTaskId(null)}
                                className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-500"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 break-words">
                                {task.fileName}
                              </span>
                              <button
                                onClick={() => {
                                  setHoveredPreview(null);
                                  setRenamingTaskId(task.id);
                                  setRenameDraft(task.fileName);
                                }}
                                title="重命名文献"
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] text-zinc-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>改名</span>
                              </button>
                              <button
                                onClick={() =>
                                  onUpdateTaskMeta(task.id, { isStarred: !task.isStarred })
                                }
                                title={task.isStarred ? '取消星标' : '星标收藏'}
                                className={`p-0.5 rounded transition-colors ${
                                  task.isStarred
                                    ? 'text-amber-500'
                                    : 'text-zinc-300 dark:text-zinc-600 hover:text-amber-500'
                                }`}
                              >
                                <Star
                                  className={`w-4 h-4 ${task.isStarred ? 'fill-amber-400' : ''}`}
                                />
                              </button>
                              <button
                                onClick={async () => {
                                  const next = !task.keepForever;
                                  await onUpdateTaskMeta(task.id, { keepForever: next });
                                  onNotify(
                                    next
                                      ? `已设为永久保留：「${task.fileName}」绝不会被自动清理`
                                      : `已取消「${task.fileName}」的单篇免清理保护`
                                  );
                                }}
                                title={
                                  task.keepForever
                                    ? '已锁定永久保留（即使开启自动清理也不会删这篇），点击取消'
                                    : '点击锁定这篇文献为「永久保留」，永不被自动清理'
                                }
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                                  task.keepForever
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : 'text-zinc-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-500/10'
                                }`}
                              >
                                {task.keepForever ? (
                                  <>
                                    <ShieldCheck className="w-3 h-3" />
                                    <span>永久保留</span>
                                  </>
                                ) : (
                                  <>
                                    <Shield className="w-3 h-3" />
                                    <span>免清理</span>
                                  </>
                                )}
                              </button>
                            </div>
                          )}

                          {/* 徽章行：CCF 等级 + 期刊年份 + 所属文件夹 + 日期 */}
                          <div className="flex items-center gap-2 flex-wrap text-[11px]">
                            {ccfRank && (
                              <span
                                className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full font-semibold border ${getCcfBadgeStyle(
                                  ccfRank
                                )}`}
                              >
                                <Award className="w-3 h-3" />
                                {ccfRank}
                              </span>
                            )}
                            {venueLabel && (
                              <span className="px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                                {venueLabel}
                                {task.analysis?.year ? ` · ${task.analysis.year}` : ''}
                              </span>
                            )}
                            {folder && folderStyle && (
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium ${folderStyle.pill}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${folderStyle.dot}`} />
                                {folder.name}
                              </span>
                            )}
                            {task.status === 'translating' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-400">
                                <Loader2 className="w-3 h-3 animate-spin" />
                                翻译中 {task.progress}%
                              </span>
                            ) : task.status === 'completed' ? (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                                已译 · {task.pages} 页
                              </span>
                            ) : null}
                            <span className="text-zinc-400 font-mono inline-flex items-center gap-1">
                              <Calendar className="w-3 h-3" />
                              {task.createdAt}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* 右侧操作区：直接用系统默认 PDF/Markdown 应用外部打开，并支持平板/手机一键滑出简介 */}
                      <div className="flex items-center gap-1.5 flex-wrap shrink-0 text-xs">
                        <button
                          onClick={() => {
                            setHoveredPreview(null);
                            setSummarySheetTask(task);
                          }}
                          title="查看论文结构化简介（支持平板与手机触屏滚动阅读）"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 font-medium transition-colors"
                        >
                          <Info className="w-3.5 h-3.5" />
                          <span>简介</span>
                        </button>
                        {translatedPath && (
                          <button
                            onClick={() => handleOpenExternal(task, 'translated', '中文译文 PDF')}
                            title={
                              canUseLocalExternalApp
                                ? '用 macOS 预览或所选 PDF 应用打开中文译文'
                                : '打开/下载云端中文译文 PDF'
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium shadow-sm transition-colors"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>打开译文</span>
                          </button>
                        )}
                        {task.filePath && (
                          <button
                            onClick={() => handleOpenExternal(task, 'original', '英文原文 PDF')}
                            title={
                              canUseLocalExternalApp
                                ? '用 macOS 预览或所选 PDF 应用打开英文原文'
                                : '打开/下载云端英文原文 PDF'
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 font-medium transition-colors"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>打开原文</span>
                          </button>
                        )}
                        {task.analysis?.markdownPath || task.analysis?.markdown ? (
                          <button
                            onClick={() =>
                              handleOpenExternal(task, 'analysis', '论文解析文档', false)
                            }
                            title="打开完整 8 维度论文解析 Markdown 文档"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 text-purple-700 dark:text-purple-300 font-medium transition-colors"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>打开解析</span>
                          </button>
                        ) : task.analysisStatus !== 'completed' ? (
                          <button
                            disabled={task.analysisStatus === 'generating'}
                            onClick={() => onTriggerAnalysis(task.id)}
                            title="自动调用大模型生成悬停简介与 CCF 2026 等级"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 text-purple-700 dark:text-purple-300 font-medium disabled:opacity-50"
                          >
                            {task.analysisStatus === 'generating' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            <span>生成简介</span>
                          </button>
                        ) : null}
                        {canUseLocalExternalApp && (
                          <button
                            onClick={() => {
                              const target = translatedPath || task.filePath;
                              if (target && window.scholarflow) {
                                window.scholarflow.revealPath(target);
                              } else {
                                onNotify('暂无可定位的本地文件');
                              }
                            }}
                            title="在 macOS 访达 (Finder) 中定位文件"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/70 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-600 dark:text-zinc-300 transition-colors"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            <span>Finder</span>
                          </button>
                        )}
                        <button
                          onClick={() => onDeleteTask(task.id)}
                          title="删除该文献记录"
                          className="p-1.5 rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* 第二行：移动文件夹下拉框 + 原地个人备注区 */}
                    <div className="pt-2.5 border-t border-zinc-100 dark:border-zinc-800/80 flex flex-wrap items-start justify-between gap-3 text-xs">
                      {/* 个人备注（直接可见 + 一键原地编辑） */}
                      <div className="flex-1 min-w-[220px]">
                        {isEditingNote ? (
                          <div className="flex items-start gap-2">
                            <textarea
                              autoFocus
                              rows={2}
                              value={noteDraft}
                              onChange={(e) => setNoteDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                  handleSubmitNote(task.id);
                                }
                                if (e.key === 'Escape') setEditingNoteTaskId(null);
                              }}
                              placeholder="写下你的备注（例如：第 3 章差分隐私预算分配方法可以借鉴到我的实验里）..."
                              className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-amber-500 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none resize-none"
                            />
                            <div className="flex flex-col gap-1">
                              <button
                                onClick={() => handleSubmitNote(task.id)}
                                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium"
                              >
                                保存
                              </button>
                              <button
                                onClick={() => setEditingNoteTaskId(null)}
                                className="px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-500 text-xs"
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        ) : task.userNote?.trim() ? (
                          <div className="flex items-start gap-2 group/note">
                            <StickyNote className="w-3.5 h-3.5 text-amber-500 mt-0.5 shrink-0" />
                            <p className="text-zinc-700 dark:text-zinc-300 leading-5 flex-1 whitespace-pre-wrap">
                              {task.userNote}
                            </p>
                            <button
                              onClick={() => {
                                setHoveredPreview(null);
                                setEditingNoteTaskId(task.id);
                                setNoteDraft(task.userNote || '');
                              }}
                              className="shrink-0 text-[11px] text-amber-600 dark:text-amber-400 hover:underline"
                            >
                              编辑备注
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => {
                              setHoveredPreview(null);
                              setEditingNoteTaskId(task.id);
                              setNoteDraft('');
                            }}
                            className="inline-flex items-center gap-1.5 text-zinc-400 hover:text-amber-600 dark:hover:text-amber-400 transition-colors"
                          >
                            <StickyNote className="w-3.5 h-3.5" />
                            <span>+ 添加个人备注</span>
                          </button>
                        )}
                      </div>

                      {/* 一键移动文件夹下拉框（绝不依赖拖拽，一点即移动） */}
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 shrink-0">
                        <FolderInput className="w-3.5 h-3.5 text-zinc-400" />
                        <span className="text-zinc-400">位置：</span>
                        <select
                          value={task.folderId || '__unfiled__'}
                          onMouseEnter={() => setHoveredPreview(null)}
                          onChange={(e) => handleMoveToFolder(task.id, e.target.value)}
                          className="bg-transparent text-zinc-800 dark:text-zinc-100 font-medium focus:outline-none cursor-pointer"
                        >
                          <option value="__unfiled__">未归类</option>
                          {folders.map((f) => (
                            <option key={f.id} value={f.id}>
                              📁 {f.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ==================== 触控友好的文献简介 Bottom Sheet / 居中弹窗（vivo Pad 6 Pro & iPhone 17 Pro Max 最佳体验） ==================== */}
      {summarySheetTask && (
        <div
          onClick={() => setSummarySheetTask(null)}
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full md:max-w-xl max-h-[82vh] rounded-t-3xl md:rounded-3xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-2xl flex flex-col overflow-hidden safe-bottom"
          >
            <div className="px-5 py-4 border-b border-zinc-200/80 dark:border-zinc-800 flex items-start justify-between gap-3 shrink-0">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap text-xs font-semibold text-blue-600 dark:text-blue-400">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>文献精读简介</span>
                  {summarySheetTask.analysis?.ccfRating?.rank && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${getCcfBadgeStyle(
                        summarySheetTask.analysis.ccfRating.rank
                      )}`}
                    >
                      {summarySheetTask.analysis.ccfRating.rank}
                    </span>
                  )}
                </div>
                <h3 className="text-base font-bold text-zinc-900 dark:text-zinc-100 leading-6">
                  {summarySheetTask.analysis?.title || summarySheetTask.fileName}
                </h3>
                {(summarySheetTask.analysis?.ccfRating?.venueName ||
                  summarySheetTask.analysis?.detectedVenue ||
                  summarySheetTask.analysis?.authors) && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {summarySheetTask.analysis?.ccfRating?.venueName ||
                      summarySheetTask.analysis?.detectedVenue}
                    {summarySheetTask.analysis?.year ? ` (${summarySheetTask.analysis.year})` : ''}
                    {summarySheetTask.analysis?.authors
                      ? ` · ${summarySheetTask.analysis.authors}`
                      : ''}
                  </p>
                )}
              </div>
              <button
                onClick={() => setSummarySheetTask(null)}
                className="p-2 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4 text-sm">
              {summarySheetTask.analysis?.tldr ? (
                <>
                  <div className="p-3.5 rounded-2xl bg-blue-50/70 dark:bg-blue-500/10 border border-blue-200/70 dark:border-blue-500/20 space-y-1">
                    <div className="text-xs font-semibold text-blue-700 dark:text-blue-300">
                      一句话总结
                    </div>
                    <p className="text-sm text-zinc-800 dark:text-zinc-100 leading-6">
                      {summarySheetTask.analysis.tldr}
                    </p>
                  </div>

                  {summarySheetTask.analysis.motivation && (
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                        研究背景与动机
                      </div>
                      <p className="text-sm text-zinc-700 dark:text-zinc-200 leading-6">
                        {summarySheetTask.analysis.motivation}
                      </p>
                    </div>
                  )}

                  {summarySheetTask.analysis.contributions &&
                    summarySheetTask.analysis.contributions.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                          核心贡献要点
                        </div>
                        <ul className="list-disc pl-5 space-y-1.5 text-sm text-zinc-700 dark:text-zinc-200 leading-6">
                          {summarySheetTask.analysis.contributions.map((c, idx) => (
                            <li key={idx}>{c}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                  {summarySheetTask.analysis.methodology && (
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                        核心方法概要
                      </div>
                      <p className="text-sm text-zinc-700 dark:text-zinc-200 leading-6">
                        {summarySheetTask.analysis.methodology}
                      </p>
                    </div>
                  )}
                </>
              ) : (
                <div className="py-8 text-center space-y-3">
                  <p className="text-sm text-zinc-500 dark:text-zinc-400">
                    这篇文献暂未生成结构化论文简介。
                  </p>
                  <button
                    disabled={summarySheetTask.analysisStatus === 'generating'}
                    onClick={() => {
                      const tid = summarySheetTask.id;
                      setSummarySheetTask(null);
                      onTriggerAnalysis(tid);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>立即生成论文简介与 CCF 评定</span>
                  </button>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-zinc-200/80 dark:border-zinc-800 flex items-center justify-end gap-2 shrink-0 bg-zinc-50/70 dark:bg-zinc-950/40">
              <button
                onClick={() => {
                  const t = summarySheetTask;
                  setSummarySheetTask(null);
                  onOpenTask(t, 'analysis');
                }}
                className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200"
              >
                查看完整 8 维解析
              </button>
              {(summarySheetTask.outputMonoPath || summarySheetTask.outputDualPath) && (
                <button
                  onClick={() => {
                    const t = summarySheetTask;
                    setSummarySheetTask(null);
                    handleOpenExternal(t, 'translated', '中文译文 PDF');
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>打开中文译文</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== 鼠标悬停浮窗简介（鼠标可平滑移入上下滚动阅读，移开自动消失） ==================== */}
      {hoveredPreview && (
        <div
          onMouseEnter={cancelHoverClose}
          onMouseLeave={scheduleHoverClose}
          style={{
            left: hoveredPreview.x,
            top: hoveredPreview.placeAbove ? undefined : hoveredPreview.y,
            bottom: hoveredPreview.placeAbove
              ? window.innerHeight - hoveredPreview.y
              : undefined,
          }}
          className="fixed z-50 w-[460px] max-w-[90vw] rounded-2xl bg-zinc-900/95 dark:bg-zinc-800/95 text-white border border-zinc-700/80 shadow-2xl backdrop-blur-md flex flex-col overflow-hidden"
        >
          {/* 浮窗固定顶栏 */}
          <div className="px-4 pt-3.5 pb-2.5 border-b border-white/10 shrink-0 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-blue-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                <span>文献简介</span>
                {hoveredPreview.task.analysis?.ccfRating?.rank && (
                  <span className="px-1.5 py-0.5 rounded bg-white/15 text-[10px] text-amber-300 font-mono">
                    {hoveredPreview.task.analysis.ccfRating.rank}
                  </span>
                )}
              </div>
              <span className="text-[10px] text-zinc-400">可移入滚轮滑动查看</span>
            </div>
            <div className="text-sm font-semibold text-white leading-5">
              {hoveredPreview.task.analysis?.title || hoveredPreview.task.fileName}
            </div>
          </div>

          {/* 浮窗可滚动内容主体：完整展示 TL;DR、研究动机、全部核心贡献与方法概要 */}
          <div className="max-h-[340px] overflow-y-auto overscroll-contain px-4 py-3 space-y-3 select-text">
            {hoveredPreview.task.analysis?.tldr ? (
              <>
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-blue-300/90">一句话总结</div>
                  <p className="text-xs text-zinc-100 leading-5">
                    {hoveredPreview.task.analysis.tldr}
                  </p>
                </div>

                {hoveredPreview.task.analysis.motivation && (
                  <div className="pt-2 border-t border-white/10 space-y-1">
                    <div className="text-[11px] font-medium text-zinc-400">研究背景与动机</div>
                    <p className="text-xs text-zinc-200 leading-5">
                      {hoveredPreview.task.analysis.motivation}
                    </p>
                  </div>
                )}

                {hoveredPreview.task.analysis.contributions &&
                  hoveredPreview.task.analysis.contributions.length > 0 && (
                    <div className="pt-2 border-t border-white/10 space-y-1">
                      <div className="text-[11px] font-medium text-zinc-400">核心贡献要点</div>
                      <ul className="list-disc pl-4 space-y-1.5 text-xs text-zinc-200 leading-5">
                        {hoveredPreview.task.analysis.contributions.map((c, idx) => (
                          <li key={idx}>{c}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                {hoveredPreview.task.analysis.methodology && (
                  <div className="pt-2 border-t border-white/10 space-y-1">
                    <div className="text-[11px] font-medium text-zinc-400">核心方法概要</div>
                    <p className="text-xs text-zinc-300 leading-5">
                      {hoveredPreview.task.analysis.methodology}
                    </p>
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs text-zinc-400 leading-5">
                这篇文献暂未生成论文解析简介，可点击卡片上的「生成简介」按钮自动提炼核心内容。
              </p>
            )}
          </div>

          {(hoveredPreview.task.analysis?.authors ||
            hoveredPreview.task.analysis?.ccfRating?.venueName) && (
            <div className="px-4 py-2 border-t border-white/10 bg-black/20 text-[11px] text-zinc-400 truncate shrink-0">
              {hoveredPreview.task.analysis?.ccfRating?.venueName ||
                hoveredPreview.task.analysis?.detectedVenue}
              {hoveredPreview.task.analysis?.year ? ` (${hoveredPreview.task.analysis.year})` : ''}
              {hoveredPreview.task.analysis?.authors
                ? ` · ${hoveredPreview.task.analysis.authors}`
                : ''}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

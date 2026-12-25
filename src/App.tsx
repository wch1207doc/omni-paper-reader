/**
 * App.tsx — 桌面端根组件（状态中枢、上次任务自动恢复与 FastAPI 后端联动）
 *
 * 教学说明：
 * 1. 关闭重开自动恢复上次任务：
 *    每次打开或翻译文献时，把 `task.id` 存入 localStorage（键名 scholarflow:lastTaskId）。
 *    下次启动从后端拉回历史任务列表后，优先恢复上次打开的任务（如果不存在则恢复最新一条），
 *    同时把原文 PDF (/pdf/original) 和译文 PDF (/pdf/mono) 挂载到左右分栏，不再强制回到示例页。
 * 2. 翻译任务轮询：
 *    当有任务处于 queued / translating 时，每 1.5 秒轮询进度，完成后自动挂载译文 PDF 并刷新词库。
 */
import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileUp } from 'lucide-react';
import { api } from './api/client';
import { CostsView } from './components/CostsView';
import { GlossaryView } from './components/GlossaryView';
import { LibraryView } from './components/LibraryView';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { TasksView } from './components/TasksView';
import { TextTranslateView } from './components/TextTranslateView';
import { WorkspaceView } from './components/WorkspaceView';
import { INITIAL_GLOSSARY, INITIAL_SETTINGS } from './data/mockData';
import {
  ActivePdfDocument,
  AppSettings,
  CacheStats,
  CostSummary,
  FolderColor,
  GlossaryDomain,
  GlossaryTerm,
  NavTab,
  OpenedPdfFile,
  PaperFolder,
  ReaderMode,
  TermStrategy,
  TextCacheItem,
  ThemeMode,
  TranslationTask,
} from './types';

const EMPTY_COST_SUMMARY: CostSummary = {
  totalCostRmb: 0,
  translateCostRmb: 0,
  analysisCostRmb: 0,
  textTranslateCostRmb: 0,
  todayCostRmb: 0,
  translatedCount: 0,
  analyzedCount: 0,
  analysisTokens: 0,
  textTranslateCount: 0,
  textTranslateTokens: 0,
  dailyStats: [],
  textLogs: [],
};

const LAST_TASK_STORAGE_KEY = 'scholarflow:lastTaskId';
const FONT_SIZE_STORAGE_KEY = 'scholarflow:uiFontSize';
const COLOR_THEME_STORAGE_KEY = 'scholarflow:colorTheme';

const DEMO_PDF: ActivePdfDocument = {
  fileName: 'Attention_Is_All_You_Need.pdf',
  sizeLabel: '2.1 MB',
  pages: 15,
  isDemo: true,
};

/** 把一条后端任务记录转换成工作台可直接渲染的双栏 PDF 文档对象 */
function buildActivePdfFromTask(task: TranslationTask): ActivePdfDocument {
  return {
    fileName: task.fileName,
    filePath: task.filePath,
    // 原文 PDF 直接通过后端的 /pdf/original 内联流式加载，重启软件也能直接看
    blobUrl: api.getTaskPdfUrl(task.id, 'original'),
    sizeLabel: task.pages ? `${task.pages} 页` : '本地 PDF',
    pages: task.pages,
    isDemo: false,
    taskId: task.id,
    outputDualPath: task.outputDualPath,
    outputMonoPath: task.outputMonoPath,
    translatedMonoUrl: task.outputMonoPath
      ? api.getTaskPdfUrl(task.id, 'mono')
      : task.outputDualPath
        ? api.getTaskPdfUrl(task.id, 'dual')
        : undefined,
    translatedDualUrl: task.outputDualPath
      ? api.getTaskPdfUrl(task.id, 'dual')
      : undefined,
  };
}

export default function App() {
  // 软件打开默认直接进入「文献管理库」，「文献翻译」页保持空白待导入状态，不再自动打开上次文献
  const [activeTab, setActiveTab] = useState<NavTab>('library');
  const [readerMode, setReaderMode] = useState<ReaderMode>('bilingual');
  const [selectedDomain, setSelectedDomain] = useState<GlossaryDomain>('NLP & LLM');

  const [backendOnline, setBackendOnline] = useState(false);
  const [glossary, setGlossary] = useState<GlossaryTerm[]>(INITIAL_GLOSSARY);
  const [tasks, setTasks] = useState<TranslationTask[]>([]);
  const [folders, setFolders] = useState<PaperFolder[]>([]);
  const [textHistory, setTextHistory] = useState<TextCacheItem[]>([]);
  const [loadedTextHistoryItem, setLoadedTextHistoryItem] = useState<TextCacheItem | null>(null);
  const [tasksSubTab, setTasksSubTab] = useState<'papers' | 'text'>('papers');
  const [costSummary, setCostSummary] = useState<CostSummary>(EMPTY_COST_SUMMARY);
  const [deepseekBalance, setDeepseekBalance] = useState<string | null>(null);
  const [deepseekCurrency, setDeepseekCurrency] = useState<string>('CNY');
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [settings, setSettings] = useState<AppSettings>(INITIAL_SETTINGS);
  const [activePdf, setActivePdf] = useState<ActivePdfDocument | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>('system');

  // 删除文献 / 文件夹 / 快译历史时的二次确认弹窗状态（防止误触删除）
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => Promise<void> | void;
  } | null>(null);

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // 全局拖拽遮罩状态 + 拖拽层级计数器（用计数器防止鼠标经过子元素触发 dragleave 导致遮罩闪烁）
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const dragDepthRef = useRef(0);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 3200);
  };

  const applyDarkClass = (isDark: boolean) => {
    document.documentElement.classList.toggle('dark', isDark);
  };

  // 1. 同步 macOS 原生深浅色主题
  useEffect(() => {
    if (window.scholarflow) {
      window.scholarflow.getTheme().then((state) => {
        setThemeMode(state.themeSource);
        applyDarkClass(state.shouldUseDarkColors);
      });
      return window.scholarflow.onThemeChanged((state) => {
        applyDarkClass(state.shouldUseDarkColors);
      });
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    applyDarkClass(mq.matches);
    const onMediaChange = (e: MediaQueryListEvent) => applyDarkClass(e.matches);
    mq.addEventListener('change', onMediaChange);
    return () => mq.removeEventListener('change', onMediaChange);
  }, []);

  // 1.5 全局界面字号与 Chrome 风格主题配色实时同步
  useEffect(() => {
    const cached = Number(localStorage.getItem(FONT_SIZE_STORAGE_KEY));
    if (cached >= 12 && cached <= 24) {
      document.documentElement.style.fontSize = `${cached}px`;
    }
    const cachedColorTheme = localStorage.getItem(COLOR_THEME_STORAGE_KEY);
    if (cachedColorTheme) {
      document.documentElement.dataset.colorTheme = cachedColorTheme;
    }
  }, []);

  useEffect(() => {
    const size = settings.uiFontSize || 16;
    document.documentElement.style.fontSize = `${size}px`;
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, String(size));
  }, [settings.uiFontSize]);

  useEffect(() => {
    const theme = settings.colorTheme || 'chrome_blue';
    document.documentElement.dataset.colorTheme = theme;
    localStorage.setItem(COLOR_THEME_STORAGE_KEY, theme);
  }, [settings.colorTheme]);

  // 2. 启动后连接本地 Python FastAPI 后端，自动恢复上次执行的任务
  useEffect(() => {
    let cancelled = false;
    let retries = 0;

    const bootstrapFromBackend = async () => {
      try {
        await api.checkHealth();
        if (cancelled) return;
        setBackendOnline(true);

        const [
          remoteGlossary,
          remoteSettings,
          remoteTasks,
          remoteCosts,
          remoteCache,
          remoteFolders,
          remoteTextHistory,
        ] = await Promise.all([
          api.fetchGlossary(),
          api.fetchSettings(),
          api.fetchTasks(),
          api.fetchCostSummary(),
          api.fetchCacheStats().catch(() => null),
          api.fetchFolders().catch(() => []),
          api.fetchTextHistory().catch(() => []),
        ]);
        if (cancelled) return;

        setGlossary(remoteGlossary);
        setSettings(remoteSettings);
        setTasks(remoteTasks);
        setCostSummary(remoteCosts);
        if (remoteCache) setCacheStats(remoteCache);
        setFolders(remoteFolders);
        setTextHistory(remoteTextHistory);

        // 异步拉取 DeepSeek 官方账号真实余额（不阻塞主界面加载）
        api
          .fetchDeepSeekBalance()
          .then((b) => {
            if (!cancelled && b.ok && b.balance !== null) {
              setDeepseekBalance(b.balance);
              setDeepseekCurrency(b.currency || 'CNY');
            }
          })
          .catch(() => {});
      } catch {
        if (!cancelled && retries < 12) {
          retries += 1;
          window.setTimeout(bootstrapFromBackend, 1000);
        }
      }
    };

    bootstrapFromBackend();
    return () => {
      cancelled = true;
    };
  }, []);

  // 3. 当有任务处于翻译中或论文解析生成中时，定时轮询后端进度
  useEffect(() => {
    if (!backendOnline) return;
    const runningTasks = tasks.filter(
      (t) =>
        t.status === 'translating' ||
        t.status === 'queued' ||
        t.analysisStatus === 'generating'
    );
    if (runningTasks.length === 0) return;

    const timer = window.setInterval(async () => {
      try {
        const [latestTasks, latestCosts] = await Promise.all([
          api.fetchTasks(),
          api.fetchCostSummary(),
        ]);
        setTasks(latestTasks);
        setCostSummary(latestCosts);

        // 当所有翻译/解析任务都结束时，自动同步一次 DeepSeek 官方账号最新余额
        const stillRunning = latestTasks.some(
          (t) =>
            t.status === 'translating' ||
            t.status === 'queued' ||
            t.analysisStatus === 'generating'
        );
        if (!stillRunning) {
          api
            .fetchDeepSeekBalance()
            .then((b) => {
              if (b.ok && b.balance !== null) {
                setDeepseekBalance(b.balance);
                setDeepseekCurrency(b.currency || 'CNY');
              }
            })
            .catch(() => {});
        }

        if (activePdf?.taskId) {
          const current = latestTasks.find((t) => t.id === activePdf.taskId);
          if (current?.status === 'completed' && !activePdf.translatedMonoUrl) {
            setActivePdf(buildActivePdfFromTask(current));
            const freshGlossary = await api.fetchGlossary();
            setGlossary(freshGlossary);
            showToast(`翻译完成！耗时 ${current.duration || ''}，已归档至「文献管理库」`);
          } else if (current?.status === 'failed') {
            showToast(current.errorMessage || '翻译失败，请检查设置');
          }
        }
      } catch {
        // 忽略单次轮询网络抖动
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [backendOnline, tasks, activePdf?.taskId, activePdf?.translatedMonoUrl]);

  // 3.5 切换到「费用统计」页面时自动刷新一次最新账单，保证文本快译与文献费用实时同步
  const refreshCostSummary = async () => {
    if (!backendOnline) return;
    try {
      const freshCosts = await api.fetchCostSummary();
      setCostSummary(freshCosts);
    } catch {
      // 忽略瞬时网络抖动
    }
  };

  const refreshTextHistory = async () => {
    if (!backendOnline) return;
    try {
      const rows = await api.fetchTextHistory();
      setTextHistory(rows);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (activeTab === 'costs' && backendOnline) {
      refreshCostSummary();
    }
    if ((activeTab === 'tasks' || activeTab === 'text_translate') && backendOnline) {
      refreshTextHistory();
    }
    if (activeTab === 'settings' && backendOnline) {
      api
        .fetchCacheStats()
        .then(setCacheStats)
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, backendOnline]);

  // 4. 仅清理本地 blob: 协议创建的临时 URL，不误释放 http:// 后端流地址
  useEffect(() => {
    return () => {
      if (activePdf?.blobUrl && activePdf.blobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(activePdf.blobUrl);
      }
    };
  }, [activePdf?.blobUrl]);

  const handleChangeTheme = async (mode: ThemeMode) => {
    setThemeMode(mode);
    if (window.scholarflow) {
      const state = await window.scholarflow.setTheme(mode);
      applyDarkClass(state.shouldUseDarkColors);
    } else {
      const isDark =
        mode === 'dark' ||
        (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      applyDarkClass(isDark);
    }
  };

  // 统一的 PDF 挂载与翻译入口：
  // - 点击「导入 PDF」时 autoStart=false，先预览再由用户点开始；
  // - 直接拖入窗口时 autoStart=true，导入后立刻自动调用 DeepSeek + PDFMathTranslate 开始翻译！
  const mountOpenedPdf = async (opened: OpenedPdfFile, autoStart: boolean) => {
    if (activePdf?.blobUrl && activePdf.blobUrl.startsWith('blob:')) {
      URL.revokeObjectURL(activePdf.blobUrl);
    }

    const blob = new Blob([new Uint8Array(opened.bytes)], { type: 'application/pdf' });
    const blobUrl = URL.createObjectURL(blob);
    const sizeMb = (opened.sizeBytes / (1024 * 1024)).toFixed(2);

    setActivePdf({
      fileName: opened.fileName,
      filePath: opened.filePath,
      blobUrl,
      sizeLabel: `${sizeMb} MB`,
      pages: 0,
      isDemo: false,
    });
    setActiveTab('workspace');

    if (!autoStart) {
      showToast(`已导入本地 PDF：${opened.fileName}，点击右侧按钮即可开始翻译`);
      return;
    }

    await startTranslationForFile(opened.filePath, opened.fileName);
  };

  // 导入本地 PDF（支持在「文献管理库」某个文件夹内导入并自动归档）
  const handleImportPdfToFolder = async (folderId: string | null) => {
    if (!window.scholarflow) {
      showToast('请在 Electron 桌面窗口中使用原生文件导入');
      return;
    }
    const opened = await window.scholarflow.openPdfDialog();
    if (!opened) return;
    if (folderId) {
      await mountOpenedPdf(opened, false);
      await startTranslationForFile(opened.filePath, opened.fileName, false, folderId);
    } else {
      await mountOpenedPdf(opened, false);
    }
  };

  const handleImportPdf = async () => {
    await handleImportPdfToFolder(null);
  };

  const activeLlmProfile =
    settings.providerProfiles?.[settings.activeProvider || 'deepseek'];
  const activeApiKey = (activeLlmProfile?.apiKey ?? settings.deepseekApiKey ?? '').trim();
  const activeProviderName = activeLlmProfile?.name || 'DeepSeek';

  // 发起真实翻译任务（支持本地缓存秒开复用 + 可选强行重译 + 可选归入指定文件夹）
  const startTranslationForFile = async (
    filePath: string,
    fileName: string,
    forceRetranslate = false,
    folderId: string | null = null
  ) => {
    if (!backendOnline) {
      showToast('本地 Python 后端尚未就绪，请稍候 2 秒重试');
      return;
    }
    if (!activeApiKey) {
      setActiveTab('settings');
      showToast(`已导入文献，请先在「引擎设置」中填入 ${activeProviderName} 的 API Key`);
      return;
    }

    try {
      const createdTask = await api.startTranslation(
        filePath,
        fileName,
        selectedDomain,
        forceRetranslate,
        folderId
      );
      localStorage.setItem(LAST_TASK_STORAGE_KEY, createdTask.id);

      // 如果命中本地已翻译缓存，直接秒开译文 PDF，绝不重复扣费！
      if (createdTask.fromCache) {
        setTasks((prev) =>
          prev.some((t) => t.id === createdTask.id)
            ? prev.map((t) => (t.id === createdTask.id ? createdTask : t))
            : [createdTask, ...prev]
        );
        setActivePdf(buildActivePdfFromTask(createdTask));
        showToast(`本地已有「${createdTask.fileName}」译文，已直接秒开（0 花费；如需重译请点右侧按钮）`);
        return;
      }

      setTasks((prev) => [createdTask, ...prev]);
      setActivePdf((prev) =>
        prev
          ? {
              ...prev,
              taskId: createdTask.id,
              translatedMonoUrl: undefined,
              translatedDualUrl: undefined,
            }
          : buildActivePdfFromTask(createdTask)
      );
      showToast(`已开始翻译「${fileName}」：正在执行版面分析、跳过参考文献与 ${activeProviderName} 翻译...`);
    } catch (err) {
      showToast(`发起翻译失败：${(err as Error).message}`);
    }
  };

  const handleStartTranslate = async () => {
    if (!activePdf?.filePath) {
      showToast('请先点击右上角「导入 PDF」或直接将 PDF 拖入窗口');
      return;
    }
    // 如果当前文献已经有译文，用户主动再点「开始翻译」则视为强制重新翻译
    const shouldForce = Boolean(activePdf.translatedMonoUrl || activePdf.translatedDualUrl);
    await startTranslationForFile(activePdf.filePath, activePdf.fileName, shouldForce, null);
  };

  // 手动触发或重新生成论文精读解析 + CCF 2026 等级评定（供工作台与文献库共同调用）
  const handleTriggerAnalysisById = async (taskId: string, switchToWorkspace = false) => {
    if (!backendOnline) {
      showToast('本地 Python 后端尚未就绪，请稍候重试');
      return;
    }
    if (!activeApiKey) {
      setActiveTab('settings');
      showToast(`请先在「引擎设置」中填入 ${activeProviderName} 的 API Key`);
      return;
    }
    try {
      const updated = await api.triggerAnalysis(taskId);
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      if (switchToWorkspace) {
        setReaderMode('analysis');
      }
      showToast('已开始生成论文简介、精读解析与 CCF 2026 等级评定，请稍候...');
    } catch (err) {
      showToast(`发起解析失败：${(err as Error).message}`);
    }
  };

  const handleGenerateAnalysis = async () => {
    if (!activePdf?.taskId) {
      showToast('请先导入并翻译这篇文献后再生成解析');
      return;
    }
    await handleTriggerAnalysisById(activePdf.taskId, true);
  };

  // 导出论文精读解析 Markdown (.md)
  const handleExportMarkdown = async () => {
    const md = activeTask?.analysis?.markdown;
    if (!md || !activePdf) {
      showToast('当前尚未生成论文解析内容');
      return;
    }
    const stem = activePdf.fileName.replace(/\.pdf$/i, '');
    const defaultName = `${stem}_论文解析.md`;
    if (window.scholarflow) {
      const res = await window.scholarflow.exportMarkdownDialog(md, defaultName);
      if (!res.canceled && res.ok && res.savedPath) {
        showToast(`已导出解析笔记到：${res.savedPath}`);
      }
      return;
    }
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultName;
    a.click();
    URL.revokeObjectURL(url);
  };

  // 使用 ref 保存最新的拖拽处理函数，避免全局 window 事件监听出现 React 闭包过期问题
  const handleDroppedPathRef = useRef<(filePath: string) => Promise<void>>(async () => {});
  handleDroppedPathRef.current = async (filePath: string) => {
    if (!filePath.toLowerCase().endsWith('.pdf')) {
      showToast('请拖入 PDF 格式的文献文件（.pdf）');
      return;
    }
    if (!window.scholarflow) return;
    const opened = await window.scholarflow.readPdfByPath(filePath);
    if (!opened) {
      showToast('无法读取拖入的 PDF 文件，请检查文件是否存在');
      return;
    }
    await mountOpenedPdf(opened, true);
  };

  // 5. 全局文件拖拽监听（拖入任意 PDF 文件松手即自动开始翻译）
  useEffect(() => {
    const isFileDrag = (e: DragEvent) =>
      Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files'));

    const onDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDraggingFile(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDraggingFile(false);
      }
    };

    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDraggingFile(false);

      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;

      const file = files[0];
      if (!file.name.toLowerCase().endsWith('.pdf')) {
        showToast('请拖入 PDF 格式的文献文件（.pdf）');
        return;
      }

      if (window.scholarflow) {
        const localPath = window.scholarflow.getPathForFile(file);
        if (localPath) {
          await handleDroppedPathRef.current(localPath);
          return;
        }
      }
      showToast('无法获取拖入文件的本地路径，请使用右上角「导入 PDF」');
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);

    // 兜底监听：如果拖到内嵌 PDF <iframe> 或 Dock 图标上，主进程会通过 pdf:droppedPath 推送路径
    const unsubDropped = window.scholarflow?.onPdfDroppedPath((filePath) => {
      setIsDraggingFile(false);
      dragDepthRef.current = 0;
      handleDroppedPathRef.current(filePath);
    });

    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      unsubDropped?.();
    };
  }, []);

  // 打开历史任务（支持指定直接进入双语对照 / 仅译文 / 论文解析）
  const handleOpenTask = (task: TranslationTask, initialMode?: ReaderMode) => {
    localStorage.setItem(LAST_TASK_STORAGE_KEY, task.id);
    setActivePdf(buildActivePdfFromTask(task));
    setSelectedDomain(task.domain);
    if (initialMode) setReaderMode(initialMode);
    setActiveTab('workspace');
    showToast(`已从本地打开文献：${task.fileName}（无需重新翻译）`);
  };

  // 更新文献元数据：重命名、移动文件夹、星标、免自动清理、标签、个人笔记
  const handleUpdateTaskMeta = async (
    taskId: string,
    patch: {
      title?: string;
      folderId?: string;
      isStarred?: boolean;
      keepForever?: boolean;
      tags?: string[];
      userNote?: string;
    }
  ) => {
    if (!backendOnline) return;
    try {
      const updated = await api.updateTaskMetadata(taskId, patch);
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      if (activePdf?.taskId === updated.id && patch.title) {
        setActivePdf((prev) => (prev ? { ...prev, fileName: updated.fileName } : prev));
      }
      if (patch.title) {
        showToast(`已重命名为：${updated.fileName}`);
      }
    } catch (err) {
      showToast(`更新文献失败：${(err as Error).message}`);
    }
  };

  // 文件夹管理 CRUD
  const handleCreateFolder = async (name: string, color: FolderColor) => {
    if (!backendOnline) return;
    try {
      const created = await api.createFolder(name, color);
      setFolders((prev) => [...prev, created]);
      showToast(`已创建文件夹「${created.name}」`);
    } catch (err) {
      showToast(`创建文件夹失败：${(err as Error).message}`);
    }
  };

  const handleUpdateFolder = async (folderId: string, name: string, color: FolderColor) => {
    if (!backendOnline) return;
    try {
      const updated = await api.updateFolder(folderId, name, color);
      setFolders((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
      showToast(`文件夹已重命名为「${updated.name}」`);
    } catch (err) {
      showToast(`重命名文件夹失败：${(err as Error).message}`);
    }
  };

  const handleDeleteFolder = async (folderId: string) => {
    if (!backendOnline) return;
    const folder = folders.find((f) => f.id === folderId);
    const countInFolder = tasks.filter((t) => t.folderId === folderId).length;
    setConfirmDialog({
      title: '确认删除文件夹？',
      message:
        `确定要删除文件夹「${folder?.name || '该文件夹'}」吗？` +
        (countInFolder > 0
          ? `其中的 ${countInFolder} 篇文献不会被删除，会自动移回「未归类」。`
          : ''),
      confirmLabel: '确认删除文件夹',
      onConfirm: async () => {
        try {
          await api.deleteFolder(folderId);
          setFolders((prev) => prev.filter((f) => f.id !== folderId));
          setTasks((prev) =>
            prev.map((t) => (t.folderId === folderId ? { ...t, folderId: null } : t))
          );
          showToast('已删除文件夹（其中的文献已移回「未归类」）');
        } catch (err) {
          showToast(`删除文件夹失败：${(err as Error).message}`);
        }
      },
    });
  };

  // 文本快译历史操作：秒开查看（不重译）、重命名、删除
  const handleOpenTextHistoryItem = (item: TextCacheItem) => {
    setLoadedTextHistoryItem(item);
    setActiveTab('text_translate');
    showToast('已从本地缓存直接打开，无需重新翻译');
  };

  const handleRenameTextHistoryItem = async (itemId: string, title: string) => {
    if (!backendOnline) return;
    try {
      const updated = await api.renameTextHistory(itemId, title);
      setTextHistory((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      showToast(title ? `已重命名为：${title}` : '已恢复默认摘要标题');
    } catch (err) {
      showToast(`重命名失败：${(err as Error).message}`);
    }
  };

  const handleDeleteTextHistoryItem = async (itemId: string) => {
    if (!backendOnline) return;
    const target = textHistory.find((x) => x.id === itemId);
    const label =
      target?.title?.trim() ||
      target?.sourceText.split('\n')[0]?.slice(0, 36) ||
      '该条记录';
    setConfirmDialog({
      title: '确认删除本地快译缓存？',
      message: `确定要删除「${label}」的本地缓存记录吗？删除后再次翻译相同内容将需要重新调用 API（费用统计账单不受影响）。`,
      confirmLabel: '确认删除',
      onConfirm: async () => {
        try {
          await api.deleteTextHistory(itemId);
          setTextHistory((prev) => prev.filter((x) => x.id !== itemId));
          showToast('已删除该条本地文本缓存');
        } catch (err) {
          showToast(`删除失败：${(err as Error).message}`);
        }
      },
    });
  };

  // 删除文献历史记录（带二次确认防止误触）
  const handleDeleteTask = (taskId: string) => {
    const target = tasks.find((t) => t.id === taskId);
    setConfirmDialog({
      title: '确认删除这篇文献记录？',
      message: `确定要从文献管理库与历史记录中移除「${target?.fileName || '该文献'}」吗？此操作不可撤销（你电脑原本的 PDF 原文件不会被删除）。`,
      confirmLabel: '确认删除文献',
      onConfirm: async () => {
        setTasks((prev) => prev.filter((t) => t.id !== taskId));
        if (backendOnline) {
          try {
            await api.deleteTask(taskId);
            const freshCosts = await api.fetchCostSummary();
            setCostSummary(freshCosts);
          } catch (err) {
            showToast(`删除记录失败：${(err as Error).message}`);
            return;
          }
        }
        if (activePdf?.taskId === taskId) {
          localStorage.removeItem(LAST_TASK_STORAGE_KEY);
          setActivePdf(null);
        }
        showToast('已删除该文献记录');
      },
    });
  };

  // 导出译文 PDF：弹出 macOS 原生「另存为」窗口让用户自选保存路径和文件名
  const handleExportPdf = async () => {
    if (!activePdf || activePdf.isDemo) {
      showToast('请先选择并翻译一篇 PDF 文献');
      return;
    }

    // 根据当前阅读模式优先选择纯中文版（仅译文）或双语对照版（双语对照）
    const preferMono = readerMode === 'zh';
    const primary = preferMono
      ? { path: activePdf.outputMonoPath, suffix: '_中文译文.pdf' }
      : { path: activePdf.outputDualPath, suffix: '_双语对照.pdf' };
    const fallback = preferMono
      ? { path: activePdf.outputDualPath, suffix: '_双语对照.pdf' }
      : { path: activePdf.outputMonoPath, suffix: '_中文译文.pdf' };

    const chosen = primary.path ? primary : fallback;
    if (!chosen.path || !window.scholarflow) {
      showToast('当前尚未生成译文 PDF，请先点击「开始翻译此文献」');
      return;
    }

    const stem = activePdf.fileName.replace(/\.pdf$/i, '');
    const defaultName = `${stem}${chosen.suffix}`;
    const res = await window.scholarflow.exportPdfDialog(chosen.path, defaultName);

    if (res.canceled) return;

    if (res.ok && res.savedPath) {
      showToast(`已导出到：${res.savedPath}`);
      return;
    }

    if (res.reason === 'missing') {
      // 磁盘上的译文文件已被删除或移动，清理过期预览方便一键重译
      setActivePdf((prev) =>
        prev
          ? {
              ...prev,
              outputDualPath: null,
              outputMonoPath: null,
              translatedDualUrl: undefined,
              translatedMonoUrl: undefined,
            }
          : null
      );
      showToast('本地译文 PDF 已被删除或移动，请点击右侧「开始翻译此文献」重新生成');
    }
  };

  // 词库 CRUD
  const handleUpdateTerm = async (id: string, zh: string, strategy: TermStrategy) => {
    setGlossary((prev) =>
      prev.map((item) => (item.id === id ? { ...item, zh, strategy } : item))
    );
    if (backendOnline) {
      try {
        await api.updateTerm(id, zh, strategy);
      } catch (err) {
        showToast(`更新词库失败：${(err as Error).message}`);
      }
    }
  };

  const handleAddTerm = async (term: Omit<GlossaryTerm, 'id'>) => {
    if (backendOnline) {
      try {
        const saved = await api.createTerm(term);
        setGlossary((prev) => [saved, ...prev]);
        return;
      } catch (err) {
        showToast(`保存术语失败：${(err as Error).message}`);
        return;
      }
    }
    setGlossary((prev) => [{ ...term, id: `term-${Date.now()}` }, ...prev]);
  };

  const handleDeleteTerm = async (id: string) => {
    setGlossary((prev) => prev.filter((item) => item.id !== id));
    if (backendOnline) {
      try {
        await api.deleteTerm(id);
      } catch (err) {
        showToast(`删除术语失败：${(err as Error).message}`);
        return;
      }
    }
    showToast('已从本地词库删除该术语');
  };

  // 批量导入 CSV / Excel (.xlsx) / JSON 词库
  const handleImportGlossaryFile = async (file: File) => {
    if (!backendOnline) {
      showToast('本地 Python 后端尚未就绪，请稍候重试');
      return;
    }
    try {
      const res = await api.importGlossaryFile(file);
      const freshGlossary = await api.fetchGlossary();
      setGlossary(freshGlossary);
      showToast(
        `批量导入完成：新增 ${res.inserted} 条，更新 ${res.updated} 条` +
          (res.skipped > 0 ? `（跳过 ${res.skipped} 条空行）` : '')
      );
    } catch (err) {
      showToast(`批量导入失败：${(err as Error).message}`);
    }
  };

  const handleRefreshBalance = async () => {
    if (!backendOnline) return;
    try {
      const [costs, bal] = await Promise.all([
        api.fetchCostSummary(),
        api.fetchDeepSeekBalance(),
      ]);
      setCostSummary(costs);
      if (bal.ok && bal.balance !== null) {
        setDeepseekBalance(bal.balance);
        setDeepseekCurrency(bal.currency || 'CNY');
        showToast(`已同步 DeepSeek 真实账户余额：${bal.currency === 'USD' ? '$' : '¥'}${bal.balance}`);
      } else {
        showToast('暂未获取到 DeepSeek 余额，请检查 API Key 或网络');
      }
    } catch {
      showToast('刷新余额失败，请稍后重试');
    }
  };

  const handleSaveSettings = async (next: AppSettings) => {
    setSettings(next);
    if (!backendOnline) {
      showToast('后端未连接，设置暂存于内存中');
      return;
    }
    try {
      const saved = await api.saveSettings(next);
      setSettings(saved);
      api
        .fetchCacheStats()
        .then(setCacheStats)
        .catch(() => {});
      showToast('设置已持久化到本地数据库');
      // 保存设置（比如刚填完 API Key）后顺手同步一次 DeepSeek 账户余额
      api
        .fetchDeepSeekBalance()
        .then((b) => {
          if (b.ok && b.balance !== null) {
            setDeepseekBalance(b.balance);
            setDeepseekCurrency(b.currency || 'CNY');
          }
        })
        .catch(() => {});
    } catch (err) {
      showToast(`保存失败：${(err as Error).message}`);
    }
  };

  const handleCleanupCache = async (opts: {
    clearAllText?: boolean;
    cleanExpiredPdf?: boolean;
  }) => {
    if (!backendOnline) return showToast('本地 Python 后端尚未就绪');
    try {
      const res = await api.cleanupCache(opts);
      setCacheStats(res.stats);
      refreshTextHistory();
      api.fetchTasks().then(setTasks).catch(() => {});
      const freedKb =
        res.freedBytes >= 1024 * 1024
          ? `${(res.freedBytes / (1024 * 1024)).toFixed(2)} MB`
          : `${(res.freedBytes / 1024).toFixed(1)} KB`;
      if (res.deletedTextCount === 0 && res.deletedPdfFiles === 0) {
        showToast('当前没有需要清理的过期缓存');
      } else {
        showToast(
          `清理完成：删除 ${res.deletedTextCount} 条文本缓存、${res.deletedPdfFiles} 个 PDF 文件，释放 ${freedKb}`
        );
      }
    } catch (err) {
      showToast(`清理缓存失败：${(err as Error).message}`);
    }
  };

  const handleTestDeepSeek = async () => {
    if (!backendOnline) return showToast('本地 Python 后端尚未就绪');
    showToast('正在测试 DeepSeek API 连通性...');
    try {
      const res = await api.testDeepSeek(settings);
      showToast(res.message);
    } catch (err) {
      showToast(`测试失败：${(err as Error).message}`);
    }
  };

  const handleTestMysql = async () => {
    if (!backendOnline) return showToast('本地 Python 后端尚未就绪');
    showToast('正在测试 MySQL 连接...');
    try {
      const res = await api.testMysql(settings);
      showToast(res.message);
    } catch (err) {
      showToast(`测试失败：${(err as Error).message}`);
    }
  };

  const activeTask = activePdf?.taskId
    ? tasks.find((t) => t.id === activePdf.taskId)
    : undefined;

  return (
    <div className="h-screen w-screen flex overflow-hidden app-canvas text-zinc-900 dark:text-zinc-100 transition-colors duration-200">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        libraryCount={tasks.length}
        glossaryCount={glossary.length}
        taskCount={tasks.length + textHistory.length}
        themeMode={themeMode}
        onChangeTheme={handleChangeTheme}
        hasApiKey={Boolean(activeApiKey) && backendOnline}
        activeProviderName={activeProviderName}
        dbType={settings.dbType}
      />

      {activeTab === 'workspace' && (
        <WorkspaceView
          activePdf={activePdf}
          activeTask={activeTask}
          readerMode={readerMode}
          onChangeReaderMode={setReaderMode}
          selectedDomain={selectedDomain}
          onChangeDomain={setSelectedDomain}
          glossary={glossary}
          onUpdateTerm={handleUpdateTerm}
          onAddTerm={handleAddTerm}
          onImportPdf={handleImportPdf}
          onStartTranslate={handleStartTranslate}
          onGenerateAnalysis={handleGenerateAnalysis}
          onExportPdf={handleExportPdf}
          onExportMarkdown={handleExportMarkdown}
          onResetDemo={() => setActivePdf(null)}
          onNotify={showToast}
        />
      )}

      {activeTab === 'library' && (
        <LibraryView
          tasks={tasks}
          folders={folders}
          autoCleanPdfCache={Boolean(settings.autoCleanPdfCache)}
          cacheRetentionDays={settings.cacheRetentionDays ?? 30}
          onToggleAutoCleanPdf={async (enabled) => {
            const nextSettings = { ...settings, autoCleanPdfCache: enabled };
            setSettings(nextSettings);
            if (backendOnline) {
              const saved = await api.saveSettings(nextSettings);
              setSettings(saved);
            }
            showToast(
              enabled
                ? `已开启 PDF 译文到期自动清理（标为「永久保留」的文献除外）`
                : '已关闭 PDF 文献自动清理：所有翻译过的文献都会永久保留'
            );
          }}
          onImportPdfToFolder={handleImportPdfToFolder}
          onOpenTask={handleOpenTask}
          onUpdateTaskMeta={handleUpdateTaskMeta}
          onTriggerAnalysis={(tid) => handleTriggerAnalysisById(tid, false)}
          onDeleteTask={handleDeleteTask}
          onCreateFolder={handleCreateFolder}
          onUpdateFolder={handleUpdateFolder}
          onDeleteFolder={handleDeleteFolder}
          onNotify={showToast}
        />
      )}

      {activeTab === 'text_translate' && (
        <TextTranslateView
          selectedDomain={selectedDomain}
          backendOnline={backendOnline}
          hasApiKey={Boolean(activeApiKey)}
          cacheRetentionDays={settings.cacheRetentionDays ?? 30}
          textHistory={textHistory}
          loadedHistoryItem={loadedTextHistoryItem}
          onClearLoadedHistoryItem={() => setLoadedTextHistoryItem(null)}
          onRefreshTextHistory={refreshTextHistory}
          onOpenFullHistory={() => {
            setTasksSubTab('text');
            setActiveTab('tasks');
          }}
          onGoSettings={() => setActiveTab('settings')}
          onNotify={showToast}
          onCostUpdated={refreshCostSummary}
        />
      )}

      {activeTab === 'glossary' && (
        <GlossaryView
          glossary={glossary}
          onAddTerm={handleAddTerm}
          onDeleteTerm={handleDeleteTerm}
          onImportGlossaryFile={handleImportGlossaryFile}
          onNotify={showToast}
        />
      )}

      {activeTab === 'tasks' && (
        <TasksView
          tasks={tasks}
          textHistory={textHistory}
          activeTaskId={activePdf?.taskId}
          initialSubTab={tasksSubTab}
          cacheRetentionDays={settings.cacheRetentionDays ?? 30}
          onImportPdf={handleImportPdf}
          onOpenTask={(t) => handleOpenTask(t)}
          onRenameTask={(tid, title) => handleUpdateTaskMeta(tid, { title })}
          onDeleteTask={handleDeleteTask}
          onOpenTextItem={handleOpenTextHistoryItem}
          onRenameTextItem={handleRenameTextHistoryItem}
          onDeleteTextItem={handleDeleteTextHistoryItem}
          onGoCacheSettings={() => setActiveTab('settings')}
          onNotify={showToast}
        />
      )}

      {activeTab === 'costs' && (
        <CostsView
          costSummary={costSummary}
          deepseekBalance={deepseekBalance}
          deepseekCurrency={deepseekCurrency}
          tasks={tasks}
          onRefreshBalance={handleRefreshBalance}
          onOpenTask={handleOpenTask}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsView
          settings={settings}
          onChangeSettings={setSettings}
          onSaveSettings={handleSaveSettings}
          onTestDeepSeek={handleTestDeepSeek}
          onTestMysql={handleTestMysql}
          themeMode={themeMode}
          onChangeTheme={handleChangeTheme}
          cacheStats={cacheStats}
          onCleanupCache={handleCleanupCache}
        />
      )}

      {/* 全局文件拖入遮罩层：覆盖在 PDF iframe 之上，确保松手一定触发导入并自动翻译 */}
      {isDraggingFile && (
        <div className="fixed inset-0 z-50 bg-blue-600/15 dark:bg-blue-500/20 backdrop-blur-sm flex items-center justify-center p-8">
          <div className="w-full max-w-md rounded-2xl border-2 border-dashed border-blue-500 bg-white/95 dark:bg-zinc-900/95 shadow-2xl p-10 text-center space-y-3 pointer-events-none">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <FileUp className="w-7 h-7" />
            </div>
            <div className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              松开即可导入并自动开始翻译
            </div>
            <div className="text-xs text-zinc-500 dark:text-zinc-400">
              支持拖入任意本地英文 PDF 文献（自动套用当前领域词库「{selectedDomain}」）
            </div>
          </div>
        </div>
      )}

      {/* 删除二次确认弹窗（防误触删除文献、文件夹或本地缓存） */}
      {confirmDialog && (
        <div
          onClick={() => setConfirmDialog(null)}
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-500/15 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {confirmDialog.title}
                </h3>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-5">
                  {confirmDialog.message}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => setConfirmDialog(null)}
                className="px-4 py-2 rounded-xl text-xs font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors"
              >
                取消
              </button>
              <button
                onClick={async () => {
                  const fn = confirmDialog.onConfirm;
                  setConfirmDialog(null);
                  await fn();
                }}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-red-600 hover:bg-red-500 text-white shadow-sm transition-colors"
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {toastMsg && (
        // 使用高对比度实色背景 + 边框，确保浅色（黑底白字）和深色（白底黑字）模式下都清晰锐利
        <div className="fixed bottom-5 right-5 z-50 max-w-md px-4 py-2.5 rounded-xl bg-zinc-900 text-white border border-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:border-zinc-300 text-xs font-medium shadow-xl">
          {toastMsg}
        </div>
      )}
    </div>
  );
}

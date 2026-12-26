/**
 * TextTranslateView.tsx — 粘贴文字实时流式翻译工作台（文本快译）
 *
 * 教学说明：
 * 本组件演示了 4 个非常实用的前端交互工程技巧：
 * 1. **防抖实时翻译 (Debounce)**：开启「实时翻译」后，用户打字停顿 650ms、粘贴停顿 120ms 自动触发；
 * 2. **本地缓存零重译 (skipNextAutoTranslateRef + SHA-256 缓存)**：点击任意历史记录或粘贴已翻译过的内容时，
 *    直接 0ms 加载本地缓存译文（¥0 花费），并提供「强制重译」按钮按需刷新；
 * 3. **AbortController 防竞态**：新粘贴文本时立刻取消尚未结束的旧流式请求，绝不串行；
 * 4. **等宽原格式对齐 + 逐行对照模式**：完整保留 CLI 帮助文档的缩进、空行与列间距，支持左右同步滚动与行号强制对齐。
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  AlignLeft,
  BookMarked,
  Check,
  ClipboardPaste,
  Clock,
  Columns2,
  Copy,
  Database,
  Eraser,
  HardDrive,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Terminal,
  Wand2,
} from 'lucide-react';
import { api } from '../api/client';
import { GlossaryTerm, TextCacheItem, TextTranslateDirection } from '../types';

interface TextTranslateViewProps {
  selectedDomain: string;
  backendOnline: boolean;
  hasApiKey: boolean;
  activeEngineLabel?: string;
  cacheRetentionDays: number;
  textHistory: TextCacheItem[];
  loadedHistoryItem: TextCacheItem | null;
  onClearLoadedHistoryItem: () => void;
  onRefreshTextHistory: () => void;
  onOpenFullHistory: () => void;
  onGoSettings: () => void;
  onNotify: (msg: string) => void;
  onCostUpdated?: () => void;
}

/** 与后端一致的轻量前端检测：仅当粘贴内容真的是代码/CLI帮助文档时才启用等宽不折行模式 */
function looksLikeCodeOrCliDoc(text: string): boolean {
  const normalized = (text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.trim()) return false;
  if (/^```/m.test(normalized)) return true;
  if (/^\s*(?:usage|synopsis|options|commands|subcommands|flags|arguments)\s*:/im.test(normalized)) {
    return true;
  }
  const cliOptCount = (normalized.match(/^\s*(?:--[a-zA-Z0-9][\w-]*|-[a-zA-Z])(?:\s|,|=|$)/gm) || []).length;
  if (cliOptCount >= 2) return true;
  const cliTableCount = (normalized.match(/^[ \t]{2,}[a-zA-Z0-9_\-.]{2,28}[ \t]{2,}\S+/gm) || []).length;
  if (cliTableCount >= 2) return true;
  const codeLineCount = (
    normalized.match(
      /^\s*(?:\$\s+\S|>>>\s+\S|(?:def|class|function|async\s+function|import|from\s+\S+\s+import|const|let|var|export|interface|type|public|private|fn|func|package|return)\s+\S|.*[{};]\s*$|.*=>\s*)/gm
    ) || []
  ).length;
  return codeLineCount >= 2;
}

export const TextTranslateView: React.FC<TextTranslateViewProps> = ({
  selectedDomain,
  backendOnline,
  hasApiKey,
  activeEngineLabel = 'AI 引擎',
  cacheRetentionDays,
  textHistory,
  loadedHistoryItem,
  onClearLoadedHistoryItem,
  onRefreshTextHistory,
  onOpenFullHistory,
  onGoSettings,
  onNotify,
  onCostUpdated,
}) => {
  const [sourceText, setSourceText] = useState('');
  const [translatedText, setTranslatedText] = useState('');
  const [direction, setDirection] = useState<TextTranslateDirection>('auto');
  const [resolvedDirection, setResolvedDirection] = useState<'en2zh' | 'zh2en'>('en2zh');
  const [domain, setDomain] = useState<string>(selectedDomain || '编程与开发');
  const [autoTranslate, setAutoTranslate] = useState<boolean>(true);
  // 默认开启智能 PDF 断行清理：普通英文自动合并异常断行，真实代码/CLI帮助文档自动检测并原样保留缩进
  const [cleanPdfBreaks, setCleanPdfBreaks] = useState<boolean>(true);
  // 编程文档模式（默认开启）：自动识别 CLI 命令、--flag 参数、函数/变量名，并启用等宽字体逐行对齐
  const [preserveCodeAndCommands, setPreserveCodeAndCommands] = useState<boolean>(true);
  // 视图布局：'split' 左右分栏（可编辑 + 同步滚动）| 'aligned' 逐行精准对照（带行号，每一行水平强制对齐）
  const [layoutMode, setLayoutMode] = useState<'split' | 'aligned'>('split');

  const [isStreaming, setIsStreaming] = useState(false);
  const [fromCache, setFromCache] = useState(false);
  const [matchedTerms, setMatchedTerms] = useState<GlossaryTerm[]>([]);
  const [protectedTokens, setProtectedTokens] = useState<string[]>([]);
  const [usageInfo, setUsageInfo] = useState<{
    tokens: number;
    costRmb: number;
    latencySec: number;
    fromCache?: boolean;
    model?: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const justPastedRef = useRef(false);
  // 关键标记：从本地历史记录加载时置为 true，跳过下一次自动翻译 useEffect，确保查看历史 100% 不重译！
  const skipNextAutoTranslateRef = useRef(false);

  // 左右双栏同步滚动引用，方便浏览长篇帮助文档时左右命令位置始终对应
  const sourceScrollRef = useRef<HTMLTextAreaElement | null>(null);
  const targetScrollRef = useRef<HTMLDivElement | null>(null);
  const syncingScrollRef = useRef<'left' | 'right' | null>(null);

  const handleSyncScroll = (side: 'left' | 'right') => {
    if (syncingScrollRef.current && syncingScrollRef.current !== side) return;
    const src = side === 'left' ? sourceScrollRef.current : targetScrollRef.current;
    const dst = side === 'left' ? targetScrollRef.current : sourceScrollRef.current;
    if (!src || !dst) return;
    const maxSrc = src.scrollHeight - src.clientHeight;
    const maxDst = dst.scrollHeight - dst.clientHeight;
    if (maxSrc <= 0 || maxDst <= 0) return;
    syncingScrollRef.current = side;
    dst.scrollTop = (src.scrollTop / maxSrc) * maxDst;
    window.requestAnimationFrame(() => {
      syncingScrollRef.current = null;
    });
  };

  // 组件卸载时清理未完成的流式请求与定时器
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
    };
  }, []);

  /** 从本地历史缓存直接秒开某条记录（不发 API 请求、不扣费） */
  const loadFromLocalCache = (item: TextCacheItem) => {
    abortRef.current?.abort();
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
    setIsStreaming(false);

    skipNextAutoTranslateRef.current = true;
    setSourceText(item.sourceText);
    setTranslatedText(item.translatedText);
    setResolvedDirection(item.direction);
    setDomain(item.domain || '编程与开发');
    setPreserveCodeAndCommands(Boolean(item.preserveCode));
    setProtectedTokens(item.protectedTokens || []);
    setMatchedTerms(item.matchedTerms || []);
    setFromCache(true);
    setUsageInfo({
      tokens: 0,
      costRmb: item.costRmb || 0,
      latencySec: 0,
      fromCache: true,
      model: item.model || undefined,
    });
  };

  // 当用户从「翻译历史 → 文本快译」点击打开某条记录时，自动直接加载到本地视图
  useEffect(() => {
    if (loadedHistoryItem) {
      loadFromLocalCache(loadedHistoryItem);
      onClearLoadedHistoryItem();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedHistoryItem]);

  const runTranslate = async (textOverride?: string, forceRefresh = false) => {
    const raw = textOverride ?? sourceText;
    // 仅去掉首尾空行，绝不裁掉第 1 行自身的缩进空格，保证原排版位置完全一致
    const input = raw.replace(/^\r?\n+|\r?\n+$/g, '');
    if (!input.trim()) {
      setTranslatedText('');
      setMatchedTerms([]);
      setProtectedTokens([]);
      setFromCache(false);
      setUsageInfo(null);
      return;
    }
    if (!backendOnline) {
      onNotify('本地 Python 后端尚未就绪，请稍候重试');
      return;
    }
    if (!hasApiKey) {
      onGoSettings();
      onNotify(`请先在「引擎设置」中填入 ${activeEngineLabel} 的 API Key`);
      return;
    }

    // 中断上一次尚未结束的流式翻译，防止输出内容互相覆盖
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsStreaming(true);
    setTranslatedText('');
    setMatchedTerms([]);
    setProtectedTokens([]);
    setFromCache(false);
    setUsageInfo(null);

    const startedAt = performance.now();
    let accOutput = '';

    try {
      await api.streamTextTranslation(
        {
          text: input,
          direction,
          domain,
          cleanPdfLineBreaks: cleanPdfBreaks,
          preserveCodeAndCommands,
          forceRefresh,
        },
        {
          onMeta: (meta) => {
            setResolvedDirection(meta.direction);
            setMatchedTerms(meta.matchedTerms || []);
            setProtectedTokens(meta.protectedTokens || []);
            setFromCache(Boolean(meta.fromCache));
          },
          onDelta: (piece) => {
            accOutput += piece;
            setTranslatedText(accOutput);
          },
          onDone: (usage, hitCache) => {
            const latencySec = (performance.now() - startedAt) / 1000;
            const isCached = Boolean(hitCache);
            setFromCache(isCached);
            setUsageInfo({
              tokens: (usage?.inputTokens || 0) + (usage?.outputTokens || 0),
              costRmb: usage?.costRmb || 0,
              latencySec,
              fromCache: isCached,
              model: usage?.model || activeEngineLabel,
            });
            onRefreshTextHistory();
            if (!isCached) {
              onCostUpdated?.();
            }
          },
        },
        controller.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        onNotify(`翻译出错：${(err as Error).message}`);
      }
    } finally {
      if (abortRef.current === controller) {
        setIsStreaming(false);
      }
    }
  };

  // 开启「实时自动翻译」时，监听文本/方向/领域/模式变化自动触发；但从历史加载时直接跳过！
  useEffect(() => {
    if (skipNextAutoTranslateRef.current) {
      skipNextAutoTranslateRef.current = false;
      return;
    }
    if (!autoTranslate) return;
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);

    if (!sourceText.trim()) {
      abortRef.current?.abort();
      setIsStreaming(false);
      setTranslatedText('');
      setMatchedTerms([]);
      setProtectedTokens([]);
      setFromCache(false);
      setUsageInfo(null);
      return;
    }

    // 粘贴进来的文字几乎立刻翻译（120ms），手工打字则停顿 650ms 后翻译节省请求
    const delay = justPastedRef.current ? 120 : 650;
    justPastedRef.current = false;

    const preserved = sourceText.replace(/^\r?\n+|\r?\n+$/g, '');
    debounceTimerRef.current = window.setTimeout(() => {
      runTranslate(preserved, false);
    }, delay);

    return () => {
      if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceText, direction, domain, cleanPdfBreaks, preserveCodeAndCommands, autoTranslate]);

  const handlePasteClipboard = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        onNotify('剪贴板里当前没有文字');
        return;
      }
      justPastedRef.current = true;
      setSourceText(clip);
      if (!autoTranslate) {
        runTranslate(clip, false);
      }
    } catch {
      onNotify('请直接在左侧输入框按 Command + V 粘贴文字');
    }
  };

  const handleCopyResult = async () => {
    if (!translatedText.trim()) return;
    await navigator.clipboard.writeText(translatedText);
    setCopied(true);
    onNotify('已复制译文到剪贴板');
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleClear = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setSourceText('');
    setTranslatedText('');
    setMatchedTerms([]);
    setProtectedTokens([]);
    setFromCache(false);
    setUsageInfo(null);
  };

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col app-canvas transition-colors duration-200">
      {/* 顶部工具栏 */}
      <header className="app-drag h-14 shrink-0 px-5 flex items-center justify-between gap-3 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-2.5">
          <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">文本快译</h1>
          <span className="hidden xl:inline-block text-xs text-zinc-400">
            粘贴即译 · 本地缓存免重复扣费
          </span>
        </div>

        {/* 翻译方向切换 */}
        <div className="app-no-drag inline-flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/90 dark:border-zinc-700/80">
          {(
            [
              { id: 'auto', label: '自动 英⇄中' },
              { id: 'en2zh', label: '英文 → 中文' },
              { id: 'zh2en', label: '中文 → 学术英文' },
            ] as { id: TextTranslateDirection; label: string }[]
          ).map((opt) => {
            const active = direction === opt.id;
            return (
              <button
                key={opt.id}
                onClick={() => setDirection(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  active
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* 右侧操作按钮 */}
        <div className="app-no-drag flex items-center gap-2">
          <select
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-xs text-zinc-700 dark:text-zinc-200"
          >
            <option value="编程与开发">词库：编程与开发</option>
            <option value="NLP & LLM">词库：NLP & LLM</option>
            <option value="通用 CS">词库：通用 CS</option>
            <option value="金融科技">词库：金融科技</option>
            <option value="密码学与隐私">词库：密码学与隐私</option>
            <option value="CV">词库：计算机视觉</option>
            <option value="Systems">词库：系统与架构</option>
          </select>

          {isStreaming ? (
            <button
              onClick={() => {
                abortRef.current?.abort();
                setIsStreaming(false);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-red-600 hover:bg-red-500 text-white shadow-sm"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>停止</span>
            </button>
          ) : (
            <button
              onClick={() => runTranslate(undefined, false)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-sm"
            >
              <Send className="w-3.5 h-3.5" />
              <span>立即翻译</span>
            </button>
          )}
        </div>
      </header>

      {/* 次级选项栏 */}
      <div className="px-5 py-2 bg-white/50 dark:bg-zinc-900/50 border-b border-zinc-200/80 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-5 flex-wrap">
          <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={autoTranslate}
              onChange={(e) => setAutoTranslate(e.target.checked)}
              className="accent-blue-600 rounded w-3.5 h-3.5"
            />
            <span className="font-medium">粘贴 / 输入后实时自动翻译</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={preserveCodeAndCommands}
              onChange={(e) => setPreserveCodeAndCommands(e.target.checked)}
              className="accent-blue-600 rounded w-3.5 h-3.5"
            />
            <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
              <Terminal className="w-3.5 h-3.5" />
              保留命令与代码标识（编程文档模式）
            </span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={cleanPdfBreaks}
              onChange={(e) => setCleanPdfBreaks(e.target.checked)}
              className="accent-blue-600 rounded w-3.5 h-3.5"
            />
            <span className="inline-flex items-center gap-1">
              <Wand2 className="w-3.5 h-3.5 text-blue-500" />
              自动清理 PDF 复制断行
            </span>
          </label>
        </div>

        {/* 右侧：视图切换（左右分栏 / 逐行对照） + 缓存保留时长快捷入口 */}
        <div className="flex items-center gap-2.5">
          <button
            onClick={onGoSettings}
            title="点击前往设置调整本地缓存保留天数"
            className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-zinc-500 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
          >
            <HardDrive className="w-3 h-3 text-emerald-500" />
            <span>{cacheRetentionDays > 0 ? `缓存 ${cacheRetentionDays} 天` : '永久缓存'}</span>
          </button>

          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700/80">
            <button
              onClick={() => setLayoutMode('split')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                layoutMode === 'split'
                  ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-sm'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
              }`}
              title="左右分栏编辑，等宽字体 + 同步滚动"
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span>左右分栏</span>
            </button>
            <button
              onClick={() => setLayoutMode('aligned')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                layoutMode === 'aligned'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
              }`}
              title="按行强制水平对齐，每一行原文命令与右侧中文说明严格一一对应"
            >
              <AlignLeft className="w-3.5 h-3.5" />
              <span>逐行对照</span>
            </button>
          </div>
        </div>
      </div>

      {/* 主体双栏编辑与流式译文区 */}
      <div className="flex-1 min-h-0 p-5 flex flex-col gap-4 overflow-hidden">
        {layoutMode === 'aligned' ? (
          /* 逐行精准对照视图：带行号，每一行原文与译文锁死在同一水平行，绝不错位 */
          <div className="flex-1 min-h-0 flex flex-col rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm overflow-hidden">
            <div className="px-4 py-2.5 border-b border-zinc-100 dark:border-zinc-800 flex items-center justify-between text-xs bg-zinc-50/70 dark:bg-zinc-950/30">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                  逐行精准对照模式（保留原缩进与行号一一对应）
                </span>
                {fromCache && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium">
                    <Database className="w-3 h-3" />
                    命中本地缓存 · 0 花费
                  </span>
                )}
                {isStreaming && (
                  <span className="inline-flex items-center gap-1 text-blue-500">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>实时对齐生成中...</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {fromCache && sourceText.trim() && (
                  <button
                    onClick={() => runTranslate(undefined, true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>强制重译</span>
                  </button>
                )}
                <button
                  onClick={handlePasteClipboard}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  <span>粘贴新文档</span>
                </button>
                <button
                  disabled={!translatedText}
                  onClick={handleCopyResult}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 disabled:opacity-40 transition-colors"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>复制译文</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {!sourceText.trim() ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center text-zinc-400 space-y-2 p-8">
                <AlignLeft className="w-7 h-7 text-zinc-300 dark:text-zinc-600" />
                <p className="text-sm">点击右上角「粘贴新文档」或切回「左右分栏」输入英文帮助文档</p>
                <p className="text-xs">每一行命令、参数和缩进都会与右侧中文说明严格水平对齐</p>
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800/70 font-mono text-[13px] leading-6">
                {(() => {
                  const srcLines = sourceText
                    .replace(/\r\n/g, '\n')
                    .replace(/\r/g, '\n')
                    .replace(/^\n+|\n+$/g, '')
                    .split('\n');
                  const dstLines = translatedText
                    ? translatedText.replace(/\r\n/g, '\n').split('\n')
                    : [];
                  const maxLen = Math.max(srcLines.length, dstLines.length);
                  return Array.from({ length: maxLen }).map((_, idx) => {
                    const leftLine = srcLines[idx] ?? '';
                    const rightLine = dstLines[idx] ?? '';
                    const isBlank = !leftLine.trim() && !rightLine.trim();
                    return (
                      <div
                        key={idx}
                        className={`grid grid-cols-1 lg:grid-cols-[44px_1fr_1fr] hover:bg-blue-500/5 transition-colors ${
                          isBlank ? 'h-4 bg-zinc-50/40 dark:bg-zinc-950/20' : ''
                        }`}
                      >
                        <div className="hidden lg:block px-2 py-1 text-right text-[11px] text-zinc-400 select-none border-r border-zinc-100 dark:border-zinc-800/70 bg-zinc-50/50 dark:bg-zinc-950/20">
                          {idx + 1}
                        </div>
                        <div className="px-4 py-1 text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-words border-r border-zinc-100 dark:border-zinc-800/70 select-text">
                          {leftLine || '\u00A0'}
                        </div>
                        <div className="px-4 py-1 text-zinc-900 dark:text-zinc-100 whitespace-pre-wrap break-words select-text">
                          {rightLine || (isStreaming && idx >= dstLines.length ? '' : '\u00A0')}
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            )}

            {/* 底部状态条 */}
            <div className="px-4 py-2 border-t border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 font-mono bg-zinc-50/50 dark:bg-zinc-950/30">
              <div className="flex items-center gap-2 flex-wrap">
                {protectedTokens.slice(0, 8).map((tok) => (
                  <span
                    key={tok}
                    className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px]"
                  >
                    {tok}
                  </span>
                ))}
              </div>
              {usageInfo && (
                <span>
                  {usageInfo.fromCache
                    ? '本地缓存秒开 · 0 Token · ¥0.00'
                    : `耗时 ${usageInfo.latencySec.toFixed(1)}s · ${usageInfo.tokens} Token · 约 ¥${usageInfo.costRmb.toFixed(4)}`}
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* 左栏：原文输入 */}
            <div className="flex flex-col rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm overflow-hidden">
              <div className="px-4 py-2.5 border-b border-zinc-100 dark:border-zinc-800 flex items-center justify-between text-xs">
                <span className="font-semibold text-zinc-700 dark:text-zinc-200">
                  原文输入（粘贴英文帮助文档 / 论文段落）
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={handlePasteClipboard}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    <span>粘贴</span>
                  </button>
                  {sourceText && (
                    <button
                      onClick={handleClear}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-zinc-500 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                    >
                      <Eraser className="w-3.5 h-3.5" />
                      <span>清空</span>
                    </button>
                  )}
                </div>
              </div>

              <textarea
                ref={sourceScrollRef}
                onScroll={() => handleSyncScroll('left')}
                value={sourceText}
                onPaste={() => {
                  justPastedRef.current = true;
                }}
                onChange={(e) => setSourceText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    runTranslate(undefined, false);
                  }
                }}
                spellCheck={false}
                placeholder="直接在这里粘贴英文文章、论文段落或命令行 --help 帮助文档（自动识别普通文章与代码格式）……"
                className={`flex-1 w-full p-5 bg-transparent resize-none text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none ${
                  preserveCodeAndCommands && looksLikeCodeOrCliDoc(sourceText)
                    ? 'font-mono text-[13px] leading-6 whitespace-pre overflow-x-auto'
                    : 'text-sm leading-7 whitespace-pre-wrap break-words'
                }`}
              />

              <div className="px-4 py-2 border-t border-zinc-100 dark:border-zinc-800 flex items-center justify-between text-xs text-zinc-400">
                <span>
                  {sourceText.length} 字符 · {sourceText ? sourceText.split('\n').length : 0} 行
                </span>
                <span>
                  {preserveCodeAndCommands && looksLikeCodeOrCliDoc(sourceText)
                    ? '已识别为编程/命令文档 · 原格式对齐'
                    : cleanPdfBreaks
                      ? '普通文章模式 · 自动合并异常断行'
                      : '普通文章模式 · 保持原换行'}
                </span>
              </div>
            </div>

            {/* 右栏：实时流式译文输出 */}
            <div className="flex flex-col rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm overflow-hidden">
              <div className="px-4 py-2.5 border-b border-zinc-100 dark:border-zinc-800 flex items-center justify-between text-xs gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-blue-600 dark:text-blue-400">
                    {resolvedDirection === 'zh2en' ? '学术英文译文' : '中文译文'}
                  </span>
                  {fromCache && !isStreaming && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium">
                      <Database className="w-3 h-3" />
                      命中本地缓存 · 0 花费
                    </span>
                  )}
                  {isStreaming && (
                    <span className="inline-flex items-center gap-1 text-blue-500">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>实时生成中...</span>
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {fromCache && sourceText.trim() && !isStreaming && (
                    <button
                      onClick={() => runTranslate(undefined, true)}
                      title={`忽略本地缓存，重新调用 ${activeEngineLabel} 翻译并覆盖缓存`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>强制重译</span>
                    </button>
                  )}
                  <button
                    disabled={!translatedText}
                    onClick={handleCopyResult}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 disabled:opacity-40 transition-colors"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>复制译文</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div
                ref={targetScrollRef}
                onScroll={() => handleSyncScroll('right')}
                className={`flex-1 overflow-y-auto p-5 text-zinc-900 dark:text-zinc-100 select-text ${
                  preserveCodeAndCommands && looksLikeCodeOrCliDoc(sourceText)
                    ? 'font-mono text-[13px] leading-6 whitespace-pre overflow-x-auto'
                    : 'text-sm leading-7 whitespace-pre-wrap break-words'
                }`}
              >
                {translatedText ? (
                  <>
                    {translatedText}
                    {isStreaming && (
                      <span className="inline-block w-1.5 h-4 ml-0.5 align-middle bg-blue-500 animate-pulse rounded-sm" />
                    )}
                  </>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-center text-zinc-400 space-y-2 select-none font-sans">
                    <Sparkles className="w-6 h-6 text-zinc-300 dark:text-zinc-600" />
                    <p className="text-sm">译文将在这里逐字实时流式显示</p>
                    <p className="text-xs">
                      已译内容自动存入本地缓存，下次查看或重贴相同内容直接秒开不扣费
                    </p>
                  </div>
                )}
              </div>

              {/* 命中术语标签条 + 自动保护命令标识 + 耗时/Token/花费栏 */}
              <div className="px-4 py-2.5 border-t border-zinc-100 dark:border-zinc-800 space-y-2 bg-zinc-50/50 dark:bg-zinc-950/30">
                {protectedTokens.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap text-xs">
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                      <Terminal className="w-3.5 h-3.5" />
                      已保护命令/代码：
                    </span>
                    {protectedTokens.slice(0, 10).map((tok) => (
                      <span
                        key={tok}
                        className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-[11px]"
                      >
                        {tok}
                      </span>
                    ))}
                    {protectedTokens.length > 10 && (
                      <span className="text-[11px] text-zinc-400">
                        +{protectedTokens.length - 10} 项
                      </span>
                    )}
                  </div>
                )}

                {matchedTerms.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap text-xs">
                    <span className="inline-flex items-center gap-1 text-zinc-500 dark:text-zinc-400 font-medium">
                      <BookMarked className="w-3.5 h-3.5 text-blue-500" />
                      命中词库：
                    </span>
                    {matchedTerms.slice(0, 8).map((t) => (
                      <span
                        key={t.id}
                        className="px-2 py-0.5 rounded-md bg-blue-500/15 text-blue-700 dark:text-blue-300 font-mono text-[11px]"
                      >
                        {t.en} → {t.strategy === 'keep_en' ? '保留英文' : t.zh}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between text-xs text-zinc-400 font-mono">
                  <span>
                    {translatedText.length} 字符 ·{' '}
                    {translatedText ? translatedText.split('\n').length : 0} 行
                  </span>
                  {usageInfo ? (
                    usageInfo.fromCache ? (
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {usageInfo.model ? `${usageInfo.model} · ` : ''}本地缓存秒开 · 0 Token · ¥0.00
                      </span>
                    ) : (
                      <span>
                        {usageInfo.model ? `${usageInfo.model} · ` : ''}耗时 {usageInfo.latencySec.toFixed(1)}s · {usageInfo.tokens} Token · 约 ¥
                        {usageInfo.costRmb.toFixed(4)}
                      </span>
                    )
                  ) : (
                    <span>当前引擎：{activeEngineLabel} · 流式加速</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 底部最近快译缓存条（直接从本地数据库读取，点击秒开不重译 + 一键进入全部历史重命名管理） */}
        {textHistory.length > 0 && (
          <div className="shrink-0 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 px-4 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 overflow-x-auto min-w-0">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-500 dark:text-zinc-400 shrink-0">
                <Clock className="w-3.5 h-3.5" />
                最近缓存（点击免重译）：
              </span>
              {textHistory.slice(0, 6).map((item) => {
                const label =
                  item.title?.trim() ||
                  item.sourceText.split('\n').find((l) => l.trim())?.trim() ||
                  item.sourceText;
                return (
                  <button
                    key={item.id}
                    onClick={() => loadFromLocalCache(item)}
                    title={label}
                    className="shrink-0 max-w-[210px] truncate px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 hover:bg-teal-500/15 hover:text-teal-700 dark:hover:text-teal-300 text-xs text-zinc-700 dark:text-zinc-300 transition-colors"
                  >
                    <span className="text-zinc-400 mr-1.5 font-mono">
                      {item.lastUsedAt.slice(5)}
                    </span>
                    {label}
                  </button>
                );
              })}
            </div>

            <button
              onClick={onOpenFullHistory}
              className="shrink-0 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              全部历史 ({textHistory.length}) →
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

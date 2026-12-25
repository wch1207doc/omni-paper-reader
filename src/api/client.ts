/**
 * src/api/client.ts — 前端与本地 Python FastAPI 后端通信的统一封装层
 *
 * 教学说明：
 * 把所有 fetch 请求集中放在一个文件里的好处：
 * 1. 组件代码里看不到满屏的 URL 和 headers 拼接，只需调用 `api.fetchGlossary()` 即可；
 * 2. 统一的错误处理函数 request<T>() 会自动解析后端的 JSON 报错信息并抛出可读的 Error；
 * 3. 以后如果要改端口或鉴权方式，只需要改这一处。
 */

import {
  AppSettings,
  CacheStats,
  CostSummary,
  FolderColor,
  GlossaryDomain,
  GlossaryTerm,
  PaperFolder,
  TermStrategy,
  TextCacheItem,
  TextTranslateDirection,
  TranslationTask,
} from '../types';

export const API_BASE = 'http://127.0.0.1:8765';

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
  });

  if (!res.ok) {
    let detail = `请求失败 (${res.status})`;
    try {
      const errData = await res.json();
      if (errData?.detail) detail = String(errData.detail);
    } catch {
      // 忽略非 JSON 错误体
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export const api = {
  // 健康检查：判断本地 Python 后端是否已启动就绪
  checkHealth: () => request<{ status: string }>('/api/health'),

  // 获取翻译与解析累计花费统计
  fetchCostSummary: () => request<CostSummary>('/api/stats/costs'),

  // 查询 DeepSeek 官方账号真实剩余余额（GET /user/balance）
  fetchDeepSeekBalance: () =>
    request<{ ok: boolean; balance: string | null; currency: string; isAvailable?: boolean }>(
      '/api/stats/balance'
    ),

  // -------- 本地词库 CRUD --------
  fetchGlossary: () => request<GlossaryTerm[]>('/api/glossary'),

  createTerm: (term: Omit<GlossaryTerm, 'id'>) =>
    request<GlossaryTerm>('/api/glossary', {
      method: 'POST',
      body: JSON.stringify(term),
    }),

  updateTerm: (id: string, zh: string, strategy: TermStrategy) =>
    request<GlossaryTerm>(`/api/glossary/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ zh, strategy }),
    }),

  deleteTerm: (id: string) =>
    request<{ deleted: boolean }>(`/api/glossary/${id}`, {
      method: 'DELETE',
    }),

  // 批量上传 CSV / Excel (.xlsx) / JSON 词库文件（使用 multipart/form-data）
  importGlossaryFile: async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${API_BASE}/api/glossary/import`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      let detail = `导入失败 (${res.status})`;
      try {
        const errData = await res.json();
        if (errData?.detail) detail = String(errData.detail);
      } catch {
        // ignore
      }
      throw new Error(detail);
    }
    return res.json() as Promise<{
      inserted: number;
      updated: number;
      skipped: number;
      total: number;
    }>;
  },

  // -------- 系统设置与连通性测试 --------
  fetchSettings: () => request<AppSettings>('/api/settings'),

  saveSettings: (settings: AppSettings) =>
    request<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  testDeepSeek: (settings: AppSettings) => {
    const activeId = settings.activeProvider || 'deepseek';
    const profile = settings.providerProfiles?.[activeId];
    return request<{ ok: boolean; message: string; latencyMs: number }>(
      '/api/settings/test-deepseek',
      {
        method: 'POST',
        body: JSON.stringify({
          deepseekApiKey: profile?.apiKey ?? settings.deepseekApiKey,
          deepseekBaseUrl: profile?.baseUrl ?? settings.deepseekBaseUrl,
          deepseekModel: profile?.model ?? settings.deepseekModel,
          providerName: profile?.name || 'DeepSeek',
        }),
      }
    );
  },

  testMysql: (settings: AppSettings) =>
    request<{ ok: boolean; message: string }>('/api/settings/test-mysql', {
      method: 'POST',
      body: JSON.stringify({
        mysqlHost: settings.mysqlHost,
        mysqlPort: settings.mysqlPort,
        mysqlDatabase: settings.mysqlDatabase,
        mysqlUser: settings.mysqlUser,
        mysqlPassword: settings.mysqlPassword,
      }),
    }),

  // -------- PDF 翻译任务 --------
  fetchTasks: () => request<TranslationTask[]>('/api/tasks'),

  startTranslation: (
    filePath: string,
    fileName: string,
    domain: GlossaryDomain,
    forceRetranslate = false,
    folderId?: string | null
  ) =>
    request<TranslationTask & { fromCache?: boolean }>('/api/tasks/translate', {
      method: 'POST',
      body: JSON.stringify({
        filePath,
        fileName,
        domain,
        forceRetranslate,
        folderId: folderId || null,
      }),
    }),

  updateTaskMetadata: (
    taskId: string,
    patch: {
      title?: string;
      folderId?: string;
      isStarred?: boolean;
      keepForever?: boolean;
      tags?: string[];
      userNote?: string;
    }
  ) =>
    request<TranslationTask>(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  renameTask: (taskId: string, title: string) =>
    request<TranslationTask>(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),

  // -------- 文献管理文件夹 CRUD --------
  fetchFolders: () => request<PaperFolder[]>('/api/folders'),

  createFolder: (name: string, color: FolderColor = 'blue') =>
    request<PaperFolder>('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name, color }),
    }),

  updateFolder: (folderId: string, name: string, color: FolderColor) =>
    request<PaperFolder>(`/api/folders/${folderId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, color }),
    }),

  deleteFolder: (folderId: string) =>
    request<{ deleted: boolean }>(`/api/folders/${folderId}`, {
      method: 'DELETE',
    }),

  fetchTaskDetail: (taskId: string) => request<TranslationTask>(`/api/tasks/${taskId}`),

  triggerAnalysis: (taskId: string) =>
    request<TranslationTask>(`/api/tasks/${taskId}/analyze`, {
      method: 'POST',
    }),

  deleteTask: (taskId: string) =>
    request<{ deleted: boolean }>(`/api/tasks/${taskId}`, {
      method: 'DELETE',
    }),

  // 生成 PDF 的内联流式预览地址（支持 original 原文 / mono 纯中文 / dual 双语版）
  getTaskPdfUrl: (taskId: string, kind: 'original' | 'mono' | 'dual' = 'mono') =>
    `${API_BASE}/api/tasks/${taskId}/pdf/${kind}?t=${Date.now()}`,

  /**
   * 粘贴文本实时流式翻译（SSE + AbortSignal）：
   * 使用原生 fetch ReadableStream 逐块解析 `data: {...}\n\n` 事件，
   * 支持在用户连续粘贴新段落时通过 AbortController 立刻中断上一次流式请求。
   */
  streamTextTranslation: async (
    params: {
      text: string;
      direction: TextTranslateDirection;
      domain: string;
      cleanPdfLineBreaks: boolean;
      preserveCodeAndCommands: boolean;
      forceRefresh?: boolean;
    },
    callbacks: {
      onMeta?: (meta: {
        direction: 'en2zh' | 'zh2en';
        cleanedText: string;
        matchedTerms: GlossaryTerm[];
        protectedTokens?: string[];
        fromCache?: boolean;
        cacheHitCount?: number;
      }) => void;
      onDelta?: (piece: string) => void;
      onDone?: (
        usage: {
          inputTokens: number;
          outputTokens: number;
          costRmb: number;
          model: string;
        },
        fromCache?: boolean
      ) => void;
    },
    signal?: AbortSignal
  ) => {
    const res = await fetch(`${API_BASE}/api/translate/text/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal,
    });

    if (!res.ok) {
      let detail = `翻译失败 (${res.status})`;
      try {
        const errData = await res.json();
        if (errData?.detail) detail = String(errData.detail);
      } catch {
        // ignore
      }
      throw new Error(detail);
    }

    const reader = res.body?.getReader();
    if (!reader) throw new Error('浏览器内核不支持流式读取');

    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() || '';

      for (const evt of events) {
        const line = evt
          .split('\n')
          .find((l) => l.startsWith('data:'));
        if (!line) continue;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr) continue;
        const payload = JSON.parse(jsonStr);

        if (payload.type === 'meta') {
          callbacks.onMeta?.(payload);
        } else if (payload.type === 'delta') {
          callbacks.onDelta?.(payload.content || '');
        } else if (payload.type === 'done') {
          callbacks.onDone?.(payload.usage, Boolean(payload.fromCache));
        } else if (payload.type === 'error') {
          throw new Error(payload.message || '流式翻译中断');
        }
      }
    }
  },

  // -------- 本地翻译缓存与历史记录管理 --------
  fetchTextHistory: (q = '') =>
    request<TextCacheItem[]>(`/api/translate/text/history?q=${encodeURIComponent(q)}`),

  renameTextHistory: (itemId: string, title: string) =>
    request<TextCacheItem>(`/api/translate/text/history/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),

  deleteTextHistory: (itemId: string) =>
    request<{ deleted: boolean }>(`/api/translate/text/history/${itemId}`, {
      method: 'DELETE',
    }),

  fetchCacheStats: () => request<CacheStats>('/api/cache/stats'),

  cleanupCache: (opts: { clearAllText?: boolean; cleanExpiredPdf?: boolean }) =>
    request<{
      deletedTextCount: number;
      deletedPdfFiles: number;
      freedBytes: number;
      stats: CacheStats;
    }>('/api/cache/cleanup', {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
};

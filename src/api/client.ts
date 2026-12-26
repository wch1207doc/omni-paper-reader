/**
 * src/api/client.ts — 全平台前端与本地/云端 FastAPI 后端通信的统一封装层
 *
 * 教学说明：
 * 1. **动态服务器地址（本地 / 云端双模式）**：
 *    - Mac 桌面版默认连接本机 `http://127.0.0.1:8765`，也可在设置中切换为你的阿里云 HTTPS 域名；
 *    - 浏览器直接访问阿里云域名时自动同源连接 `window.location.origin`；
 *    - 安卓平板（vivo Pad 6 Pro）与 iPhone 原生 App 读取已保存的云端服务器地址。
 * 2. **自动携带 JWT 认证令牌**：
 *    - 登录云端账号后，所有 REST 请求、SSE 文本快译流、PDF 上传与内联预览都会自动附带认证凭证；
 *    - 收到 401 时触发全局未登录回调，自动弹出优雅的登录页。
 */

import { Capacitor } from '@capacitor/core';
import {
  AppSettings,
  AuthUser,
  CacheStats,
  CostSummary,
  FolderColor,
  GlossaryDomain,
  GlossaryTerm,
  PaperFolder,
  SystemInfo,
  TermStrategy,
  TextCacheItem,
  TextTranslateDirection,
  TranslationTask,
  UserDeviceSession,
} from '../types';
import { APP_VERSION } from '../version';

export const LOCAL_API_BASE = 'http://127.0.0.1:8765';
// 官方固定云端同步服务器地址：全端客户端默认直连，无需用户手动填写
export const DEFAULT_CLOUD_API_BASE = 'https://aipczzcc.asia';
const SERVER_URL_STORAGE_KEY = 'omni:serverUrl';
const AUTH_TOKEN_STORAGE_KEY = 'omni:authToken';
const DEVICE_ID_STORAGE_KEY = 'omni:deviceId';
const SAVED_ACCOUNTS_STORAGE_KEY = 'omni:savedAccounts';

export interface SavedAccountEntry {
  account: string;
  username: string;
  email?: string;
  password: string;
  lastLoginAt: string;
}

/** 读取本机记住的账号列表（仿 QQ 登录记忆，按最近使用时间倒序） */
export function getSavedAccounts(): SavedAccountEntry[] {
  try {
    const raw = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x) => x && typeof x.account === 'string' && typeof x.password === 'string');
  } catch {
    return [];
  }
}

/** 将账号密码保存到本机快速登录列表（最多保留 10 个常用账号） */
export function saveAccountCredential(entry: Omit<SavedAccountEntry, 'lastLoginAt'>): SavedAccountEntry[] {
  const nowStr = new Date().toLocaleDateString('zh-CN');
  const prev = getSavedAccounts();
  const key = (entry.username || entry.account).trim().toLowerCase();
  const filtered = prev.filter(
    (item) =>
      (item.username || item.account).trim().toLowerCase() !== key &&
      item.account.trim().toLowerCase() !== entry.account.trim().toLowerCase()
  );
  const next: SavedAccountEntry[] = [
    {
      account: entry.account.trim(),
      username: (entry.username || entry.account).trim(),
      email: (entry.email || '').trim(),
      password: entry.password,
      lastLoginAt: nowStr,
    },
    ...filtered,
  ].slice(0, 10);
  localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, JSON.stringify(next));
  return next;
}

/** 从本机记住的账号列表中移除某账号 */
export function removeSavedAccount(accountOrUsername: string): SavedAccountEntry[] {
  const key = (accountOrUsername || '').trim().toLowerCase();
  const next = getSavedAccounts().filter(
    (item) =>
      item.account.trim().toLowerCase() !== key &&
      item.username.trim().toLowerCase() !== key
  );
  localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, JSON.stringify(next));
  return next;
}

/** 用户修改密码后，同步更新本机已记住的密码 */
export function updateSavedAccountPassword(username: string, newPassword: string): void {
  const key = (username || '').trim().toLowerCase();
  if (!key) return;
  const list = getSavedAccounts();
  let changed = false;
  const next = list.map((item) => {
    if (
      item.username.trim().toLowerCase() === key ||
      item.account.trim().toLowerCase() === key
    ) {
      changed = true;
      return { ...item, password: newPassword };
    }
    return item;
  });
  if (changed) {
    localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, JSON.stringify(next));
  }
}

/** 获取或生成当前设备的稳定唯一标识与可读设备名称（用于多端在线监控展示） */
export function getClientDeviceMeta(): {
  deviceId: string;
  deviceName: string;
  platform: 'macos' | 'windows' | 'android' | 'ios' | 'web';
  appVersion: string;
} {
  let deviceId = localStorage.getItem(DEVICE_ID_STORAGE_KEY) || '';
  if (!deviceId) {
    const rand =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    deviceId = `dev-${rand}`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const capPlat = Capacitor.getPlatform();
  let platform: 'macos' | 'windows' | 'android' | 'ios' | 'web' = 'web';
  let deviceName = 'Web 浏览器';

  if (isElectronEnv()) {
    const ep = window.scholarflow?.platform || '';
    if (ep === 'win32' || /windows/i.test(ua)) {
      platform = 'windows';
      deviceName = 'Windows 桌面客户端';
    } else {
      platform = 'macos';
      deviceName = 'macOS 桌面客户端';
    }
  } else if (capPlat === 'android') {
    platform = 'android';
    const isTablet = Math.max(window.screen?.width || 0, window.screen?.height || 0) >= 800;
    const modelMatch = ua.match(/Android [^;)]+;\s*([^;)]+?)(?:\s+Build\/|[;)])/i);
    const rawModel = modelMatch?.[1]?.trim() || '';
    // Android 14+ Chromium UA 缩减会把型号统一替换成单字母 "K"，忽略该占位符
    const validModel = rawModel && rawModel.length > 2 && rawModel.toUpperCase() !== 'K' ? rawModel : '';
    deviceName = validModel
      ? `${validModel} (Android)`
      : isTablet
        ? 'Android 平板客户端'
        : 'Android 手机客户端';
  } else if (capPlat === 'ios') {
    platform = 'ios';
    deviceName = /ipad/i.test(ua) ? 'iPad 客户端' : 'iPhone 客户端';
  } else {
    platform = 'web';
    const browser = /Edg\//i.test(ua)
      ? 'Edge'
      : /Chrome\//i.test(ua)
        ? 'Chrome'
        : /Safari\//i.test(ua)
          ? 'Safari'
          : /Firefox\//i.test(ua)
            ? 'Firefox'
            : '浏览器';
    const osName = /Windows/i.test(ua)
      ? 'Windows'
      : /iPhone/i.test(ua)
        ? 'iPhone'
        : /iPad/i.test(ua)
          ? 'iPad'
          : /Android/i.test(ua)
            ? 'Android'
            : /Mac OS X/i.test(ua)
              ? 'macOS'
              : 'Web';
    deviceName = `${osName} · ${browser} 网页版`;
  }

  return { deviceId, deviceName, platform, appVersion: APP_VERSION };
}

/** 判断当前是否运行在 Electron 桌面壳内 */
export function isElectronEnv(): boolean {
  return typeof window !== 'undefined' && Boolean(window.scholarflow);
}

/** 判断当前是否运行在 Capacitor 原生移动端（vivo Pad 6 Pro Android / iPhone 17 Pro Max iOS） */
export function isNativeMobileEnv(): boolean {
  return Capacitor.isNativePlatform();
}

/** 判断移动端是否已经配置了云端服务器地址 */
export function hasConfiguredCloudServer(): boolean {
  const saved = (localStorage.getItem(SERVER_URL_STORAGE_KEY) || '').trim();
  return Boolean(saved);
}

/** 规范化用户输入的服务器地址（去掉末尾斜杠，补全协议） */
export function normalizeServerUrl(raw: string): string {
  const s = (raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  // 本机地址默认 http，公网域名默认 https
  if (/^(127\.0\.0\.1|localhost|192\.168\.|10\.)/i.test(s)) {
    return `http://${s}`;
  }
  return `https://${s}`;
}

/** 获取当前生效的后端基地址（Mac / Windows / vivo Pad / iPhone / Web 五端完全统一，均默认直连官方云端） */
export function getApiBase(): string {
  const saved = localStorage.getItem(SERVER_URL_STORAGE_KEY);
  if (saved && saved.trim()) {
    const norm = normalizeServerUrl(saved);
    // 自动清理早期版本遗留的本机 127.0.0.1 缓存，保证 Mac 与其他四端行为完全一致
    if (norm === LOCAL_API_BASE) {
      localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    } else {
      return norm;
    }
  }
  // 网页端部署在官方域名同源下时直接复用同源地址
  if (
    !isElectronEnv() &&
    !isNativeMobileEnv() &&
    typeof window !== 'undefined' &&
    window.location.protocol.startsWith('http')
  ) {
    const port = window.location.port;
    if (port !== '5173' && port !== '4173') {
      return window.location.origin;
    }
  }
  return DEFAULT_CLOUD_API_BASE;
}

export function setApiBase(url: string): string {
  const normalized = normalizeServerUrl(url);
  if (!normalized || normalized === DEFAULT_CLOUD_API_BASE) {
    localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    return DEFAULT_CLOUD_API_BASE;
  }
  localStorage.setItem(SERVER_URL_STORAGE_KEY, normalized);
  return normalized;
}

export function isUsingCloudServer(): boolean {
  const base = getApiBase();
  return !base.startsWith('http://127.0.0.1') && !base.startsWith('http://localhost');
}

export function getAuthToken(): string {
  return localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) || '';
}

export function setAuthToken(token: string): void {
  if (token) {
    localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  }
}

export function clearAuthToken(): void {
  localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
}

// 401 全局回调（由 App.tsx 注册，登录过期时自动切回登录界面）
let unauthorizedListener: (() => void) | null = null;
export function onUnauthorized(cb: () => void): () => void {
  unauthorizedListener = cb;
  return () => {
    if (unauthorizedListener === cb) unauthorizedListener = null;
  };
}

function buildAuthHeaders(extra?: HeadersInit): Record<string, string> {
  const headers: Record<string, string> = {};
  if (extra) {
    if (extra instanceof Headers) {
      extra.forEach((v, k) => {
        headers[k] = v;
      });
    } else if (Array.isArray(extra)) {
      for (const [k, v] of extra) headers[k] = v;
    } else {
      Object.assign(headers, extra);
    }
  }
  const token = getAuthToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const dev = getClientDeviceMeta();
  headers['X-Device-Id'] = dev.deviceId;
  headers['X-Device-Platform'] = dev.platform;
  headers['X-Device-Name'] = encodeURIComponent(dev.deviceName);
  headers['X-App-Version'] = dev.appVersion;
  return headers;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  // 默认 20 秒超时保护，避免弱网或网络异常时按钮一直卡死在「加载中」
  const controller = new AbortController();
  const externalSignal = options?.signal;
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  const timeoutId = window.setTimeout(() => controller.abort(), 20000);

  let res: Response;
  try {
    res = await fetch(`${getApiBase()}${path}`, {
      ...options,
      signal: controller.signal,
      headers: buildAuthHeaders({
        'Content-Type': 'application/json',
        ...(options?.headers || {}),
      }),
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new Error('请求超时，请检查网络连接后重试');
    }
    throw new Error('无法连接服务器，请检查网络状态');
  } finally {
    window.clearTimeout(timeoutId);
  }

  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    unauthorizedListener?.();
  }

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
  // 健康检查与系统运行模式探测（本机单机 local vs 云端多用户 cloud）
  checkHealth: () =>
    request<{ status: string; mode?: 'local' | 'cloud' }>('/api/health'),

  fetchSystemInfo: () => request<SystemInfo>('/api/system/info'),

  fetchAppVersion: () =>
    request<{
      version: string;
      minShellVersion?: string;
      releaseNotes?: string;
      downloadUrl?: string;
      webBundleUrl?: string;
      platformDownloads?: { android?: string; mac?: string; win?: string; web_bundle?: string };
    }>('/api/app/version'),

  // -------- 多用户认证与多设备在线会话 --------
  register: (username: string, password: string, email: string) => {
    const dev = getClientDeviceMeta();
    return request<{ accessToken: string; tokenType: string; sessionId?: string; user: AuthUser }>(
      '/api/auth/register',
      {
        method: 'POST',
        body: JSON.stringify({
          username,
          email,
          password,
          deviceId: dev.deviceId,
          deviceName: dev.deviceName,
          platform: dev.platform,
          appVersion: dev.appVersion,
        }),
      }
    );
  },

  login: (account: string, password: string) => {
    const dev = getClientDeviceMeta();
    return request<{ accessToken: string; tokenType: string; sessionId?: string; user: AuthUser }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({
          account,
          password,
          deviceId: dev.deviceId,
          deviceName: dev.deviceName,
          platform: dev.platform,
          appVersion: dev.appVersion,
        }),
      }
    );
  },

  logout: () =>
    request<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  heartbeat: () =>
    request<{ ok: boolean; sessionId?: string }>('/api/auth/heartbeat', {
      method: 'POST',
    }),

  fetchSessions: () =>
    request<{ sessions: UserDeviceSession[]; currentSessionId: string }>('/api/auth/sessions'),

  revokeSession: (sessionId: string) =>
    request<{ ok: boolean; sessionId: string }>(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),

  fetchMe: () => request<{ user: AuthUser; mode: 'local' | 'cloud' }>('/api/auth/me'),

  changePassword: (oldPassword: string, newPassword: string) =>
    request<{ ok: boolean; message: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ oldPassword, newPassword }),
    }),

  deleteAccount: (password: string) =>
    request<{ ok: boolean; deleted: boolean }>('/api/auth/delete-account', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  // 获取翻译与解析累计花费统计
  fetchCostSummary: () => request<CostSummary>('/api/stats/costs'),

  // 查询 DeepSeek 官方账号真实剩余余额（GET /user/balance）
  fetchDeepSeekBalance: () =>
    request<{ ok: boolean; balance: string | null; currency: string; isAvailable?: boolean }>(
      '/api/stats/balance'
    ),

  // -------- 本地/云端词库 CRUD --------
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

  // 批量上传 CSV / Excel (.xlsx) / JSON 词库文件
  importGlossaryFile: async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${getApiBase()}/api/glossary/import`, {
      method: 'POST',
      headers: buildAuthHeaders(),
      body: formData,
    });
    if (res.status === 401) unauthorizedListener?.();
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

  // 全平台云端 PDF 上传与翻译（供云端模式 Mac / iPhone / vivo Pad / 网页统一使用）
  uploadPdfAndTranslate: async (
    file: File,
    domain: GlossaryDomain,
    folderId?: string | null,
    forceRetranslate = false
  ): Promise<TranslationTask & { fromCache?: boolean }> => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('domain', domain);
    if (folderId) formData.append('folderId', folderId);
    formData.append('forceRetranslate', forceRetranslate ? 'true' : 'false');

    const res = await fetch(`${getApiBase()}/api/tasks/upload`, {
      method: 'POST',
      headers: buildAuthHeaders(),
      body: formData,
    });
    if (res.status === 401) unauthorizedListener?.();
    if (!res.ok) {
      let detail = `上传失败 (${res.status})`;
      try {
        const errData = await res.json();
        if (errData?.detail) detail = String(errData.detail);
      } catch {
        // ignore
      }
      throw new Error(detail);
    }
    return res.json();
  },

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

  // 生成带认证凭证的 PDF 内联流式地址（支持 original 原文 / mono 纯中文 / dual 双语版）
  getTaskPdfUrl: (taskId: string, kind: 'original' | 'mono' | 'dual' = 'mono') => {
    const token = getAuthToken();
    const qs = new URLSearchParams({ t: String(Date.now()) });
    if (token) qs.set('token', token);
    return `${getApiBase()}/api/tasks/${taskId}/pdf/${kind}?${qs.toString()}`;
  },

  // 生成带认证凭证的论文解析 Markdown 下载/预览地址
  getTaskAnalysisMdUrl: (taskId: string) => {
    const token = getAuthToken();
    const qs = new URLSearchParams({ t: String(Date.now()) });
    if (token) qs.set('token', token);
    return `${getApiBase()}/api/tasks/${taskId}/analysis/md?${qs.toString()}`;
  },

  /**
   * 粘贴文本实时流式翻译（SSE + AbortSignal + 自动附带 JWT）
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
    const res = await fetch(`${getApiBase()}/api/translate/text/stream`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
      signal,
    });

    if (res.status === 401) unauthorizedListener?.();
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
        const line = evt.split('\n').find((l) => l.startsWith('data:'));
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

  // -------- 本地/云端翻译缓存与历史记录管理 --------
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

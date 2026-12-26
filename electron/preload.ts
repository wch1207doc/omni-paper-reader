/**
 * electron/preload.ts — 安全桥接脚本（Preload Script）
 *
 * 教学说明：
 * 通过 contextBridge.exposeInMainWorld，只把白名单里的几个方法挂载到 window.scholarflow 上，
 * 这样 React 页面可以调用 `window.scholarflow.openPdfDialog()` 打开原生文件框，
 * 又不会把整个 Node.js 权限暴露给前端。
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface OpenedPdfFile {
  filePath: string;
  fileName: string;
  sizeBytes: number;
  bytes: Uint8Array;
}

export interface NativeThemeState {
  shouldUseDarkColors: boolean;
  themeSource: 'system' | 'light' | 'dark';
}

export interface ExportPdfResult {
  ok: boolean;
  canceled: boolean;
  savedPath?: string;
  reason?: 'missing';
}

const scholarflowApi = {
  platform: process.platform,
  openPdfDialog: (): Promise<OpenedPdfFile | null> => ipcRenderer.invoke('dialog:openPdf'),
  // Electron 32+ 移除了 File.path，官方推荐用 webUtils.getPathForFile 获取拖入文件的真实磁盘路径
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  readPdfByPath: (filePath: string): Promise<OpenedPdfFile | null> =>
    ipcRenderer.invoke('file:readPdf', filePath),
  onPdfDroppedPath: (callback: (filePath: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, filePath: string) => callback(filePath);
    ipcRenderer.on('pdf:droppedPath', listener);
    return () => ipcRenderer.removeListener('pdf:droppedPath', listener);
  },
  onRequestRefresh: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('app:requestRefresh', listener);
    return () => ipcRenderer.removeListener('app:requestRefresh', listener);
  },
  getShellVersion: (): Promise<string> => ipcRenderer.invoke('app:getShellVersion'),
  applyHotUpdate: (
    bundleUrl: string,
    targetVersion: string
  ): Promise<{ ok: boolean; version?: string; sizeKb?: number; error?: string }> =>
    ipcRenderer.invoke('app:applyHotUpdate', bundleUrl, targetVersion),
  onHotUpdateProgress: (callback: (payload: { pct: number; status: string }) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { pct: number; status: string }
    ) => callback(payload);
    ipcRenderer.on('app:hotUpdateProgress', listener);
    return () => ipcRenderer.removeListener('app:hotUpdateProgress', listener);
  },
  exportPdfDialog: (sourcePath: string, defaultFileName: string): Promise<ExportPdfResult> =>
    ipcRenderer.invoke('dialog:exportPdf', sourcePath, defaultFileName),
  exportMarkdownDialog: (content: string, defaultFileName: string): Promise<ExportPdfResult> =>
    ipcRenderer.invoke('dialog:exportMarkdown', content, defaultFileName),
  revealPath: (targetPath: string): Promise<boolean> =>
    ipcRenderer.invoke('shell:revealPath', targetPath),
  openExternalPath: (
    targetPath: string,
    appPath?: string | null
  ): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('shell:openPath', targetPath, appPath),
  downloadAndOpenRemote: (
    url: string,
    fileName: string,
    cacheKey: string,
    appPath?: string | null
  ): Promise<{ ok: boolean; fromCache: boolean; localPath?: string; error?: string }> =>
    ipcRenderer.invoke('shell:downloadAndOpenRemote', url, fileName, cacheKey, appPath),
  getLocalPaperCacheInfo: (): Promise<{ dirPath: string; fileCount: number; totalBytes: number }> =>
    ipcRenderer.invoke('shell:getLocalPaperCacheInfo'),
  openLocalPaperCacheDir: (): Promise<{ ok: boolean; dirPath: string; error?: string }> =>
    ipcRenderer.invoke('shell:openLocalPaperCacheDir'),
  clearLocalPaperCache: (): Promise<{
    ok: boolean;
    deletedCount: number;
    freedBytes: number;
    dirPath: string;
  }> => ipcRenderer.invoke('shell:clearLocalPaperCache'),
  listPdfApps: (): Promise<{ name: string; path: string }[]> =>
    ipcRenderer.invoke('shell:listPdfApps'),
  pickExternalApp: (): Promise<{ name: string; path: string } | null> =>
    ipcRenderer.invoke('dialog:pickApp'),
  getTheme: (): Promise<NativeThemeState> => ipcRenderer.invoke('theme:get'),
  setTheme: (source: 'system' | 'light' | 'dark'): Promise<NativeThemeState> =>
    ipcRenderer.invoke('theme:set', source),
  onThemeChanged: (callback: (state: NativeThemeState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: NativeThemeState) => callback(state);
    ipcRenderer.on('theme:changed', listener);
    return () => ipcRenderer.removeListener('theme:changed', listener);
  },
};

contextBridge.exposeInMainWorld('scholarflow', scholarflowApi);

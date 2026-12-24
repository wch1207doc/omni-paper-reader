/**
 * electron/main.ts — Electron 主进程入口（运行在 Node.js 环境）
 *
 * 教学说明：
 * Electron 采用「双进程架构」：
 * 1. 主进程 (main.ts)：负责创建原生 macOS 窗口、调用系统 API（文件选择框、Finder、深色模式）。
 * 2. 渲染进程 (src/ 里的 React)：负责绘制界面，出于安全考虑不能直接读写本地文件系统。
 * 两者通过 ipcMain.handle / ipcRenderer.invoke 异步通信（类似前后端发请求）。
 */
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;

/**
 * 自动拉起本地 Python FastAPI 后端（Sidecar 模式）：
 * 按优先级查找后端目录，确保无论是在项目里 `npm run dev`，
 * 还是把打包好的 ScholarFlow.app 拖到「应用程序 (/Applications)」里双击打开，都能准确找到 Python 环境。
 */
function resolveBackendDir(): string | null {
  const candidates = [
    path.join(process.resourcesPath, 'backend'),
    path.resolve(__dirname, '..', 'backend'),
    path.join(app.getPath('documents'), 'paper-translator-assistant', 'backend'),
    path.join(app.getPath('documents'), 'scholarflow', 'backend'),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, '.venv', 'bin', 'python')) &&
      fs.existsSync(path.join(dir, 'main.py'))
    ) {
      return dir;
    }
  }
  return null;
}

function startPythonBackend() {
  const backendDir = resolveBackendDir();
  if (!backendDir) {
    console.warn('[ScholarFlow] 未找到 Python 后端虚拟环境，跳过自动拉起');
    return;
  }

  const pythonBin = path.join(backendDir, '.venv', 'bin', 'python');
  const mainScript = path.join(backendDir, 'main.py');

  backendProcess = spawn(pythonBin, [mainScript], {
    cwd: backendDir,
    stdio: 'pipe',
  });

  backendProcess.stdout?.on('data', (chunk) => {
    console.log('[Backend]', chunk.toString().trim());
  });
  backendProcess.stderr?.on('data', (chunk) => {
    console.error('[Backend]', chunk.toString().trim());
  });
  backendProcess.on('exit', (code) => {
    console.log('[Backend] exited with code', code);
    backendProcess = null;
  });
}

function stopPythonBackend() {
  if (backendProcess && !backendProcess.killed) {
    backendProcess.kill('SIGTERM');
    backendProcess = null;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1040,
    minHeight: 680,
    title: '文献翻译助手',
    // hiddenInset 隐藏默认灰色标题栏，但保留左上角 macOS 红黄绿交通灯按钮，让 UI 融为一体
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 17 },
    // macOS 原生毛玻璃材质（类似 Finder / 备忘录左侧栏效果）
    vibrancy: 'sidebar',
    visualEffectState: 'active',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#18181b' : '#f5f5f7',
    webPreferences: {
      // preload 脚本在渲染进程加载前注入，是主进程与 React 之间唯一的安全桥梁
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, // 开启上下文隔离，防止网页脚本篡改 Electron 内部对象
      nodeIntegration: false, // 禁止渲染进程直接使用 Node.js，符合官方安全最佳实践
      sandbox: false,
    },
  });

  // 开发模式加载 Vite 热更新服务；打包后的生产模式加载本地 dist/index.html
  const devUrl = process.env.ELECTRON_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // 防止把 PDF 拖到内嵌 <iframe> 上时 Electron 直接跳转页面覆盖掉 React 界面：
  // 拦截 file://*.pdf 导航，把真实路径转给前端自动导入并翻译
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('file://') && decodeURIComponent(url).toLowerCase().endsWith('.pdf')) {
      event.preventDefault();
      try {
        const localPath = fileURLToPath(url);
        mainWindow?.webContents.send('pdf:droppedPath', localPath);
      } catch (err) {
        console.error('[ScholarFlow] 解析拖入 PDF 路径失败:', err);
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// 支持在 macOS 上直接把 PDF 文件拖到程序坞 (Dock) 的 ScholarFlow 图标上打开并翻译
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (filePath.toLowerCase().endsWith('.pdf') && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pdf:droppedPath', filePath);
  }
});

// 监听 macOS 系统深浅色切换（比如傍晚自动变深色），主动推送给 React 渲染进程
nativeTheme.on('updated', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('theme:changed', {
      shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
      themeSource: nativeTheme.themeSource,
    });
  }
});

// IPC 接口 1：获取当前主题状态
ipcMain.handle('theme:get', () => {
  return {
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
    themeSource: nativeTheme.themeSource,
  };
});

// IPC 接口 2：设置主题模式（system / light / dark），同时同步原生窗口底色
ipcMain.handle('theme:set', (_event, source: 'system' | 'light' | 'dark') => {
  nativeTheme.themeSource = source;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#18181b' : '#f5f5f7');
  }
  return {
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
    themeSource: nativeTheme.themeSource,
  };
});

// IPC 接口 3：弹出 macOS 原生文件选择框，读取用户选中的 PDF 二进制内容返回给前端
ipcMain.handle('dialog:openPdf', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择计算机文献 PDF',
    properties: ['openFile'],
    filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  const filePath = result.filePaths[0];
  const fileName = path.basename(filePath);
  const stats = fs.statSync(filePath);
  const bytes = fs.readFileSync(filePath);

  return {
    filePath,
    fileName,
    sizeBytes: stats.size,
    bytes: new Uint8Array(bytes),
  };
});

// IPC 接口 3.5：按本地路径读取 PDF（供窗口拖拽 / Dock 拖入直接导入并翻译使用）
ipcMain.handle('file:readPdf', async (_event, filePath: string) => {
  if (!filePath || !fs.existsSync(filePath)) {
    return null;
  }
  const fileName = path.basename(filePath);
  const stats = fs.statSync(filePath);
  const bytes = fs.readFileSync(filePath);
  return {
    filePath,
    fileName,
    sizeBytes: stats.size,
    bytes: new Uint8Array(bytes),
  };
});

// IPC 接口 4：在 macOS Finder 中高亮显示指定文件
ipcMain.handle('shell:revealPath', async (_event, targetPath: string) => {
  if (targetPath && fs.existsSync(targetPath)) {
    shell.showItemInFolder(targetPath);
    return true;
  }
  return false;
});

// IPC 接口 5：弹出 macOS 原生「另存为」对话框，让用户自选导出目录与文件名，拷贝译文 PDF 并在 Finder 中定位
ipcMain.handle(
  'dialog:exportPdf',
  async (_event, sourcePath: string, defaultFileName: string) => {
    if (!mainWindow || !sourcePath || !fs.existsSync(sourcePath)) {
      return { ok: false, canceled: false, reason: 'missing' as const };
    }

    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出翻译版 PDF',
      defaultPath: path.join(app.getPath('desktop'), defaultFileName),
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    });

    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true };
    }

    fs.copyFileSync(sourcePath, result.filePath);
    shell.showItemInFolder(result.filePath);
    return { ok: true, canceled: false, savedPath: result.filePath };
  }
);

// IPC 接口 6：弹出 macOS 原生「另存为」对话框，导出论文精读解析 Markdown (.md) 文档
ipcMain.handle(
  'dialog:exportMarkdown',
  async (_event, content: string, defaultFileName: string) => {
    if (!mainWindow || !content) {
      return { ok: false, canceled: false };
    }

    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出论文解析笔记 (Markdown)',
      defaultPath: path.join(app.getPath('desktop'), defaultFileName),
      filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
    });

    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true };
    }

    fs.writeFileSync(result.filePath, content, 'utf-8');
    shell.showItemInFolder(result.filePath);
    return { ok: true, canceled: false, savedPath: result.filePath };
  }
);

app.setName('文献翻译助手');

app.whenReady().then(() => {
  startPythonBackend();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('will-quit', () => {
  stopPythonBackend();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

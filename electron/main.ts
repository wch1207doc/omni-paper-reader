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
import { ChildProcess, execFile, spawn } from 'child_process';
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
    title: '全能文献阅读工具',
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

// IPC 接口 4.5：调用 macOS 系统默认或用户指定的关联应用（如预览 / WPS / Adobe Acrobat）直接打开文件
ipcMain.handle(
  'shell:openPath',
  async (_event, targetPath: string, appPath?: string | null) => {
    if (!targetPath || !fs.existsSync(targetPath)) {
      return { ok: false, error: '本地文件不存在或已被移动' };
    }
    // 如果用户指定了某个具体应用（例如 WPS Office / Adobe Acrobat / 预览），用 macOS `open -a` 精准打开
    if (appPath && appPath.trim()) {
      return await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        execFile('open', ['-a', appPath.trim(), targetPath], (err) => {
          if (err) {
            resolve({ ok: false, error: err.message || '无法使用所选应用打开该文件' });
          } else {
            resolve({ ok: true });
          }
        });
      });
    }
    const errMsg = await shell.openPath(targetPath);
    if (errMsg) {
      return { ok: false, error: errMsg };
    }
    return { ok: true };
  }
);

// IPC 接口 4.6：自动扫描 macOS 本机已安装的常见 PDF 阅读器（预览、WPS、Adobe Acrobat、Zotero、浏览器等）
ipcMain.handle('shell:listPdfApps', async () => {
  const knownRules: { match: RegExp; label?: string; priority: number }[] = [
    { match: /^Preview\.app$/i, label: '预览 (Preview)', priority: 1 },
    { match: /wps/i, label: 'WPS Office', priority: 2 },
    { match: /acrobat/i, priority: 3 },
    { match: /pdf\s*expert/i, priority: 4 },
    { match: /foxit/i, priority: 5 },
    { match: /skim/i, priority: 6 },
    { match: /pdfgear|updf|pdf\s*reader/i, priority: 7 },
    { match: /zotero/i, label: 'Zotero', priority: 8 },
    { match: /marginnote/i, priority: 9 },
    { match: /google\s*chrome/i, label: 'Google Chrome', priority: 10 },
    { match: /microsoft\s*edge/i, label: 'Microsoft Edge', priority: 11 },
    { match: /^Safari\.app$/i, label: 'Safari', priority: 12 },
  ];

  const scanRoots = [
    '/System/Applications',
    '/Applications',
    path.join(app.getPath('home'), 'Applications'),
  ];

  const found: { name: string; path: string; priority: number }[] = [];
  const seenPaths = new Set<string>();

  const inspectBundle = (appBundlePath: string) => {
    const base = path.basename(appBundlePath);
    if (!base.toLowerCase().endsWith('.app') || seenPaths.has(appBundlePath)) return;
    const rule = knownRules.find((r) => r.match.test(base));
    if (!rule) return;
    seenPaths.add(appBundlePath);
    found.push({
      name: rule.label || base.replace(/\.app$/i, ''),
      path: appBundlePath,
      priority: rule.priority,
    });
  };

  for (const root of scanRoots) {
    if (!fs.existsSync(root)) continue;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const fullPath = path.join(root, ent.name);
      if (ent.name.toLowerCase().endsWith('.app')) {
        inspectBundle(fullPath);
      } else if (ent.isDirectory() && root === '/Applications') {
        // 兼容像 `/Applications/Adobe Acrobat DC/Adobe Acrobat.app` 这样嵌套在子文件夹里的应用
        try {
          const subEntries = fs.readdirSync(fullPath, { withFileTypes: true });
          for (const sub of subEntries) {
            if (sub.name.toLowerCase().endsWith('.app')) {
              inspectBundle(path.join(fullPath, sub.name));
            }
          }
        } catch {
          // 忽略无权限子目录
        }
      }
    }
  }

  found.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  return found.map(({ name, path: appPath }) => ({ name, path: appPath }));
});

// IPC 接口 4.7：弹出原生应用选择器，允许用户手动指定任意 macOS `.app` 作为打开方式
ipcMain.handle('dialog:pickApp', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择用于打开 PDF 的应用程序',
    defaultPath: '/Applications',
    properties: ['openFile'],
    filters: [{ name: 'macOS 应用程序', extensions: ['app'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const appPath = result.filePaths[0];
  return {
    name: path.basename(appPath).replace(/\.app$/i, ''),
    path: appPath,
  };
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

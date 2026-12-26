/**
 * electron/main.ts — Electron 主进程入口（运行在 Node.js 环境）
 *
 * 教学说明：
 * Electron 采用「双进程架构」：
 * 1. 主进程 (main.ts)：负责创建原生 macOS 窗口、调用系统 API（文件选择框、Finder、深色模式）。
 * 2. 渲染进程 (src/ 里的 React)：负责绘制界面，出于安全考虑不能直接读写本地文件系统。
 * 两者通过 ipcMain.handle / ipcRenderer.invoke 异步通信（类似前后端发请求）。
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron';
import { ChildProcess, execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import * as zlib from 'zlib';
import { fileURLToPath } from 'url';

let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

/** 获取指定后端目录下的 Python 虚拟环境可执行文件路径（兼容 macOS 与 Windows） */
function getVenvPythonPath(backendDir: string): string {
  return isWin
    ? path.join(backendDir, '.venv', 'Scripts', 'python.exe')
    : path.join(backendDir, '.venv', 'bin', 'python');
}

/**
 * 自动拉起本地 Python FastAPI 后端（Sidecar 模式）：
 * 按优先级查找后端目录，确保无论是在项目里 `npm run dev`，
 * 还是打包后的 macOS .app / Windows .exe 双击打开，都能准确找到 Python 环境。
 * （Windows 仅连接云端服务器时无需安装本地 Python，跳过拉起即可直接登录云端！）
 */
function resolveBackendDir(): string | null {
  const candidates = [
    path.join(process.resourcesPath, 'backend'),
    path.resolve(__dirname, '..', 'backend'),
    path.join(path.dirname(app.getPath('exe')), 'backend'),
    path.join(app.getPath('documents'), 'paper-translator-assistant', 'backend'),
    path.join(app.getPath('documents'), 'scholarflow', 'backend'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(getVenvPythonPath(dir)) && fs.existsSync(path.join(dir, 'main.py'))) {
      return dir;
    }
  }
  return null;
}

function startPythonBackend() {
  const backendDir = resolveBackendDir();
  if (!backendDir) {
    console.warn('[OmniPaper] 未找到本地 Python 后端虚拟环境，跳过自动拉起（可直接使用云端同步模式）');
    return;
  }

  const pythonBin = getVenvPythonPath(backendDir);
  const mainScript = path.join(backendDir, 'main.py');

  backendProcess = spawn(pythonBin, [mainScript], {
    cwd: backendDir,
    stdio: 'pipe',
    windowsHide: true,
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
  const winIconPath = path.join(__dirname, '..', 'build', isWin ? 'icon.ico' : 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: '全能文献阅读工具',
    autoHideMenuBar: isWin,
    ...(fs.existsSync(winIconPath) ? { icon: winIconPath } : {}),
    // macOS 保留红黄绿交通灯 + 毛玻璃侧栏；Windows 使用清爽原生标题栏
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 17 },
          vibrancy: 'sidebar' as const,
          visualEffectState: 'active' as const,
        }
      : {}),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#18181b' : '#f5f5f7',
    webPreferences: {
      // preload 脚本在渲染进程加载前注入，是主进程与 React 之间唯一的安全桥梁
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, // 开启上下文隔离，防止网页脚本篡改 Electron 内部对象
      nodeIntegration: false, // 禁止渲染进程直接使用 Node.js，符合官方安全最佳实践
      sandbox: false,
    },
  });

  if (isWin) {
    mainWindow.setMenuBarVisibility(false);
  }

  // 所有外部链接（版本更新下载页等）统一交由系统默认浏览器打开，Mac 与 Windows 行为完全一致
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // 电脑端鼠标右键菜单：支持在任意页面右键「🔄 刷新最新云端数据」与「📂 打开本机文献缓存」，同时保留输入框标准复制粘贴
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const template: Electron.MenuItemConstructorOptions[] = [];
    if (params.isEditable) {
      template.push(
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
        { type: 'separator' }
      );
    } else if (params.selectionText && params.selectionText.trim().length > 0) {
      template.push({ label: '复制选中文字', role: 'copy' }, { type: 'separator' });
    }
    template.push(
      {
        label: '刷新最新云端数据',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('app:requestRefresh');
          }
        },
      },
      {
        label: '打开本机文献缓存文件夹',
        click: () => {
          const cacheDir = getLocalPaperCacheDir();
          shell.openPath(cacheDir);
        },
      }
    );
    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: mainWindow || undefined });
  });

  // 开发模式加载 Vite 热更新服务；打包后的生产模式优先加载已验证的新版热更新包，失败自动回滚到内置 dist/index.html
  const devUrl = process.env.ELECTRON_DEV_URL;
  const builtinIndex = path.join(__dirname, '../dist/index.html');
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    const initialHtml = resolveInitialIndexHtml(builtinIndex);
    mainWindow.loadFile(initialHtml);
    mainWindow.webContents.on('did-fail-load', (_ev, _code, _desc, validatedURL) => {
      // 如果热更新包加载异常，自动清理并无缝回滚到内置 dist/index.html，绝不白屏
      if (validatedURL && validatedURL.includes('hot-dist') && mainWindow && !mainWindow.isDestroyed()) {
        try {
          fs.rmSync(getHotUpdateDir(), { recursive: true, force: true });
        } catch {
          // ignore
        }
        mainWindow.loadFile(builtinIndex);
      }
    });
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

/** 获取本机文献缓存目录（Mac / Windows 桌面端下载云端文献后自动缓存一份，再次打开 0 流量秒开） */
function getLocalPaperCacheDir(): string {
  const dir = path.join(app.getPath('userData'), 'paper-cache');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/** 清理文件名中的非法路径字符，防止 Windows 路径报错 */
function sanitizeLocalFileName(raw: string, fallbackExt = '.pdf'): string {
  const ext = path.extname(raw || '') || fallbackExt;
  const base = path
    .basename(raw || 'paper', path.extname(raw || ''))
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);
  return `${base || 'paper'}${ext}`;
}

/** 调用系统默认应用或用户指定的本地阅读器（WPS / Adobe / 预览）打开本地磁盘文件 */
async function openLocalFileWithApp(
  targetPath: string,
  appPath?: string | null
): Promise<{ ok: boolean; error?: string }> {
  if (!targetPath || !fs.existsSync(targetPath)) {
    return { ok: false, error: '本地文件不存在或已被移动' };
  }
  if (appPath && appPath.trim()) {
    const chosen = appPath.trim();
    if (isWin) {
      try {
        const child = spawn(chosen, [targetPath], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.unref();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error).message || '无法使用所选程序打开该文件' };
      }
    }
    return await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      execFile('open', ['-a', chosen, targetPath], (err) => {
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

/** 使用 Node 原生流式下载云端文件到本地磁盘（支持重定向，先写 .tmp 完成后原子改名，绝不损坏缓存） */
function downloadRemoteFile(urlStr: string, destPath: string, redirectsLeft = 5): Promise<void> {
  return new Promise((resolve, reject) => {
    const mod = urlStr.startsWith('https:') ? https : http;
    const req = mod.get(urlStr, { timeout: 120000 }, (res) => {
      const code = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, urlStr).toString();
        downloadRemoteFile(nextUrl, destPath, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (code < 200 || code >= 300) {
        res.resume();
        reject(new Error(`服务器返回 HTTP ${code}`));
        return;
      }

      const tmpPath = `${destPath}.downloading`;
      const out = fs.createWriteStream(tmpPath);
      res.pipe(out);

      out.on('finish', () => {
        out.close(() => {
          try {
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            fs.renameSync(tmpPath, destPath);
            resolve();
          } catch (err) {
            try {
              fs.unlinkSync(tmpPath);
            } catch {
              // ignore
            }
            reject(err);
          }
        });
      });

      const fail = (err: Error) => {
        out.close(() => {
          try {
            fs.unlinkSync(tmpPath);
          } catch {
            // ignore
          }
          reject(err);
        });
      };
      res.on('error', fail);
      out.on('error', fail);
    });

    req.on('timeout', () => {
      req.destroy(new Error('下载超时，请检查网络连接'));
    });
    req.on('error', reject);
  });
}

// IPC 接口 4.5：调用系统默认或用户指定的关联应用（macOS 预览/WPS/Adobe 或 Windows WPS/Adobe/Edge）直接打开文件
ipcMain.handle(
  'shell:openPath',
  async (_event, targetPath: string, appPath?: string | null) => {
    return openLocalFileWithApp(targetPath, appPath);
  }
);

// IPC 接口 4.55：云端文献本机缓存优先打开（若本机已有缓存直接秒开 0 服务器负载；首次自动下载落盘并用本机阅读器打开，彻底告别浏览器卡顿）
ipcMain.handle(
  'shell:downloadAndOpenRemote',
  async (
    _event,
    url: string,
    fileName: string,
    cacheKey: string,
    appPath?: string | null
  ) => {
    try {
      const cacheDir = getLocalPaperCacheDir();
      const ext = path.extname(fileName || '') || '.pdf';
      const safeName = sanitizeLocalFileName(fileName, ext);
      const base = safeName.slice(0, safeName.length - ext.length);
      const cleanKey = (cacheKey || 'doc').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
      const cachedPath = path.join(cacheDir, `${base}__${cleanKey}${ext}`);

      let fromCache = false;
      if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 256) {
        fromCache = true;
      } else {
        await downloadRemoteFile(url, cachedPath);
      }

      const openRes = await openLocalFileWithApp(cachedPath, appPath);
      if (!openRes.ok) {
        return { ok: false, fromCache, localPath: cachedPath, error: openRes.error };
      }
      return { ok: true, fromCache, localPath: cachedPath };
    } catch (err) {
      return {
        ok: false,
        fromCache: false,
        error: (err as Error).message || '下载或打开云端文献失败',
      };
    }
  }
);

// IPC 接口 4.56：获取本机已缓存的云端 PDF 数量与占用空间
ipcMain.handle('shell:getLocalPaperCacheInfo', async () => {
  const dirPath = getLocalPaperCacheDir();
  let fileCount = 0;
  let totalBytes = 0;
  try {
    for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!ent.isFile() || ent.name.endsWith('.downloading')) continue;
      const st = fs.statSync(path.join(dirPath, ent.name));
      fileCount += 1;
      totalBytes += st.size;
    }
  } catch {
    // ignore
  }
  return { dirPath, fileCount, totalBytes };
});

// IPC 接口 4.57：直达打开本机文献缓存文件夹（Finder / Windows 资源管理器），方便用户自行决定保留或删除
ipcMain.handle('shell:openLocalPaperCacheDir', async () => {
  const dirPath = getLocalPaperCacheDir();
  const errMsg = await shell.openPath(dirPath);
  return { ok: !errMsg, dirPath, error: errMsg || undefined };
});

// IPC 接口 4.58：一键清空本机文献 PDF 缓存（仅删除本机副本，不影响云端文献）
ipcMain.handle('shell:clearLocalPaperCache', async () => {
  const dirPath = getLocalPaperCacheDir();
  let deletedCount = 0;
  let freedBytes = 0;
  try {
    for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      const full = path.join(dirPath, ent.name);
      try {
        freedBytes += fs.statSync(full).size;
        fs.unlinkSync(full);
        deletedCount += 1;
      } catch {
        // ignore locked files
      }
    }
  } catch {
    // ignore
  }
  return { ok: true, deletedCount, freedBytes, dirPath };
});

/** 语义化点分版本比较（如 "0.24" vs "0.23.0"）：a > b 返回 1，相等返回 0，a < b 返回 -1 */
function compareSemver(a: string, b: string): number {
  const pa = (a || '0')
    .replace(/^v/i, '')
    .split('.')
    .map((s) => parseInt(s, 10) || 0);
  const pb = (b || '0')
    .replace(/^v/i, '')
    .split('.')
    .map((s) => parseInt(s, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

/** 获取桌面端轻量前端热更新目录（userData/hot-dist） */
function getHotUpdateDir(): string {
  return path.join(app.getPath('userData'), 'hot-dist');
}

/** 决定启动时加载热更新前端还是内置前端：仅当热更新版本号严格高于内置安装包版本时才启用 */
function resolveInitialIndexHtml(builtinIndex: string): string {
  try {
    const hotDir = getHotUpdateDir();
    const metaPath = path.join(hotDir, 'meta.json');
    const hotIndex = path.join(hotDir, 'index.html');
    if (fs.existsSync(metaPath) && fs.existsSync(hotIndex)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      const hotVer = String(meta?.version || '').trim();
      const shellVer = app.getVersion();
      if (hotVer && compareSemver(hotVer, shellVer) > 0) {
        return hotIndex;
      }
    }
  } catch {
    // 任意解析失败均安全回退内置前端
  }
  return builtinIndex;
}

/**
 * 纯 Node.js 标准 ZIP 解压器（基于内置 zlib.inflateRawSync，零外部命令依赖，Mac 与 Windows 100% 通用）：
 * 解析 End of Central Directory + Central Directory，支持 STORE(0) 与 DEFLATE(8)，带路径穿越安全防护。
 */
function extractZipBuffer(zipBuf: Buffer, targetDir: string): number {
  const minEocd = 22;
  const maxComment = Math.min(zipBuf.length - minEocd, 65535);
  let eocdOffset = -1;
  for (let i = zipBuf.length - minEocd; i >= zipBuf.length - minEocd - maxComment; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('热更新包格式无效（未找到 ZIP 目录尾）');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const resolvedRoot = path.resolve(targetDir);
  fs.mkdirSync(resolvedRoot, { recursive: true });

  let pos = cdOffset;
  let extracted = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > zipBuf.length || zipBuf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('热更新包结构损坏');
    }
    const method = zipBuf.readUInt16LE(pos + 10);
    const compressedSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);
    const entryName = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf-8');
    pos += 46 + nameLen + extraLen + commentLen;

    const cleanRel = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.endsWith('/')) continue;

    const destPath = path.resolve(resolvedRoot, cleanRel);
    if (!destPath.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`非法热更新路径：${cleanRel}`);
    }

    if (zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error('ZIP 本地文件头校验失败');
    }
    const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const rawData = zipBuf.subarray(dataStart, dataStart + compressedSize);

    let outBuf: Buffer;
    if (method === 0) {
      outBuf = rawData;
    } else if (method === 8) {
      outBuf = zlib.inflateRawSync(rawData);
    } else {
      throw new Error(`不支持的 ZIP 压缩方式: ${method}`);
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, outBuf);
    extracted += 1;
  }

  return extracted;
}

/** 带实时进度回调的远程文件下载器（供桌面端 160KB 极速热更新使用） */
function downloadBufferWithProgress(
  urlStr: string,
  onProgress: (pct: number) => void,
  redirectsLeft = 5
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const mod = urlStr.startsWith('https:') ? https : http;
    const req = mod.get(urlStr, { timeout: 60000 }, (res) => {
      const code = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, urlStr).toString();
        downloadBufferWithProgress(nextUrl, onProgress, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (code < 200 || code >= 300) {
        res.resume();
        reject(new Error(`服务器返回 HTTP ${code}`));
        return;
      }

      const total = Number(res.headers['content-length'] || 0);
      const chunks: Buffer[] = [];
      let downloaded = 0;

      res.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        downloaded += chunk.length;
        if (total > 0) {
          onProgress(Math.min(85, Math.max(5, Math.round((downloaded / total) * 85))));
        }
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('下载热更新包超时')));
    req.on('error', reject);
  });
}

// IPC 接口 4.59：查询当前桌面端 Electron 外壳版本号（用于判断能否走 160KB 极速热更新）
ipcMain.handle('app:getShellVersion', () => {
  return app.getVersion();
});

// IPC 接口 4.60：执行桌面端轻量前端热更新（仅下载 ~160KB dist 压缩包，1 秒内原地无感升级！）
ipcMain.handle('app:applyHotUpdate', async (_event, bundleUrl: string, targetVersion: string) => {
  const sendProgress = (pct: number, status: string) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:hotUpdateProgress', { pct, status });
    }
  };

  try {
    sendProgress(5, '正在连接云端拉取轻量更新包...');
    const zipBuf = await downloadBufferWithProgress(bundleUrl, (pct) => {
      sendProgress(pct, `正在下载轻量前端更新包 (${pct}%)...`);
    });

    sendProgress(88, `下载完成（${(zipBuf.length / 1024).toFixed(0)} KB），正在校验解压...`);
    const hotDir = getHotUpdateDir();
    const stagingDir = path.join(app.getPath('userData'), `hot-dist-staging-${Date.now()}`);
    fs.rmSync(stagingDir, { recursive: true, force: true });

    const count = extractZipBuffer(zipBuf, stagingDir);
    const stagedIndex = path.join(stagingDir, 'index.html');
    if (count === 0 || !fs.existsSync(stagedIndex)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      throw new Error('热更新包缺少核心入口文件 index.html');
    }

    fs.writeFileSync(
      path.join(stagingDir, 'meta.json'),
      JSON.stringify(
        {
          version: targetVersion,
          shellVersion: app.getVersion(),
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf-8'
    );

    sendProgress(96, '正在原子切换至新版本...');
    const backupDir = path.join(app.getPath('userData'), `hot-dist-bak-${Date.now()}`);
    if (fs.existsSync(hotDir)) {
      fs.renameSync(hotDir, backupDir);
    }
    fs.renameSync(stagingDir, hotDir);
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup
    }

    sendProgress(100, `v${targetVersion} 更新完成，正在重新载入界面...`);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadFile(path.join(hotDir, 'index.html'));
      }
    }, 350);

    return { ok: true, version: targetVersion, sizeKb: Math.round(zipBuf.length / 1024) };
  } catch (err) {
    return { ok: false, error: (err as Error).message || '热更新失败' };
  }
});

// IPC 接口 4.6：自动扫描本机已安装的常见 PDF 阅读器（同时兼容 macOS 与 Windows）
ipcMain.handle('shell:listPdfApps', async () => {
  if (isWin) {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env['LOCALAPPDATA'] || '';
    const winCandidates: { name: string; paths: string[] }[] = [
      {
        name: 'WPS Office',
        paths: [
          path.join(localApp, 'Kingsoft', 'WPS Office', 'ksolaunch.exe'),
          path.join(pf, 'Kingsoft', 'WPS Office', 'ksolaunch.exe'),
          path.join(pf86, 'Kingsoft', 'WPS Office', 'ksolaunch.exe'),
        ],
      },
      {
        name: 'Adobe Acrobat',
        paths: [
          path.join(pf, 'Adobe', 'Acrobat DC', 'Acrobat', 'Acrobat.exe'),
          path.join(pf86, 'Adobe', 'Acrobat Reader DC', 'Reader', 'AcroRd32.exe'),
        ],
      },
      {
        name: 'Microsoft Edge',
        paths: [
          path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ],
      },
      {
        name: 'Google Chrome',
        paths: [
          path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ],
      },
      {
        name: 'Zotero',
        paths: [
          path.join(pf, 'Zotero', 'zotero.exe'),
          path.join(pf86, 'Zotero', 'zotero.exe'),
        ],
      },
    ];
    const results: { name: string; path: string }[] = [];
    for (const item of winCandidates) {
      const hit = item.paths.find((p) => p && fs.existsSync(p));
      if (hit) results.push({ name: item.name, path: hit });
    }
    return results;
  }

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

// IPC 接口 4.7：弹出原生应用选择器，允许用户手动指定任意 macOS `.app` 或 Windows `.exe` 作为打开方式
ipcMain.handle('dialog:pickApp', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择用于打开 PDF 的应用程序',
    defaultPath: isWin ? process.env['ProgramFiles'] || 'C:\\Program Files' : '/Applications',
    properties: ['openFile'],
    filters: isWin
      ? [{ name: 'Windows 应用程序', extensions: ['exe'] }]
      : [{ name: 'macOS 应用程序', extensions: ['app'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const appPath = result.filePaths[0];
  return {
    name: path.basename(appPath).replace(/\.(app|exe)$/i, ''),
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

app.setName('全能文献阅读工具');

app.whenReady().then(() => {
  // 全端统一架构：Mac 与 Windows 桌面端均默认直连云端服务，不再在本机搞特殊自动拉起本地 Python 后端
  // （仅当开发者显式设置 OMNI_LOCAL_BACKEND=1 调试本机后端时才拉起）
  if (process.env.OMNI_LOCAL_BACKEND === '1') {
    startPythonBackend();
  }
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

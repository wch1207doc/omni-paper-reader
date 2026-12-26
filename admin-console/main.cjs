/**
 * admin-console/main.cjs — Mac 专属「全能文献服务器控制台」独立桌面端主进程
 *
 * 教学说明：
 * 本应用完全独立于普通用户客户端，仅安装在你自己的 Mac 上：
 * - 管理员密钥保存在本机 `~/.omni-paper-admin.json`（权限 600，绝不进入项目源码或 GitHub）；
 * - 通过 HTTPS + `X-Admin-Token` 安全管理你的阿里云服务器（https://aipczzcc.asia）。
 */
const { app, BrowserWindow, ipcMain, nativeTheme, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_FILE = path.join(os.homedir(), '.omni-paper-admin.json');

function loadAdminConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      return {
        serverUrl: data.serverUrl || 'https://aipczzcc.asia',
        adminToken: data.adminToken || '',
      };
    }
  } catch {
    // ignore
  }
  return { serverUrl: 'https://aipczzcc.asia', adminToken: '' };
}

function saveAdminConfig(cfg) {
  const payload = {
    serverUrl: (cfg.serverUrl || 'https://aipczzcc.asia').trim().replace(/\/+$/, ''),
    adminToken: (cfg.adminToken || '').trim(),
  };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(payload, null, 2), { mode: 0o600 });
  return payload;
}

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1260,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    title: '全能文献服务器控制台',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 17 },
    vibrancy: 'sidebar',
    visualEffectState: 'active',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111318' : '#f4f6fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

ipcMain.handle('admin:loadConfig', () => loadAdminConfig());
ipcMain.handle('admin:saveConfig', (_e, cfg) => saveAdminConfig(cfg));

app.setName('全能文献服务器控制台');
app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

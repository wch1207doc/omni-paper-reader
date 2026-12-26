/**
 * admin-console/main.cjs — Mac 专属「全能文献服务器控制台」独立桌面端主进程
 *
 * 教学说明：
 * 本应用完全独立于普通用户客户端，仅安装在你自己的 Mac 上：
 * - 管理员密钥与阿里云只读账单 RAM AccessKey 均仅保存在本机 `~/.omni-paper-admin.json`（权限 600，绝不上传服务器或 GitHub）；
 * - 通过 HTTPS + `X-Admin-Token` 安全管理你的阿里云服务器（https://aipczzcc.asia）；
 * - 通过 Node 原生加密直连阿里云官方费用中心 OpenAPI (`business.aliyuncs.com`) 查询实时余额与账单。
 */
const { app, BrowserWindow, ipcMain, nativeTheme, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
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
        aliyunAccessKeyId: data.aliyunAccessKeyId || '',
        aliyunAccessKeySecret: data.aliyunAccessKeySecret || '',
      };
    }
  } catch {
    // ignore
  }
  return {
    serverUrl: 'https://aipczzcc.asia',
    adminToken: '',
    aliyunAccessKeyId: '',
    aliyunAccessKeySecret: '',
  };
}

function saveAdminConfig(cfg) {
  const prev = loadAdminConfig();
  const payload = {
    serverUrl: (cfg.serverUrl !== undefined ? cfg.serverUrl : prev.serverUrl || 'https://aipczzcc.asia')
      .trim()
      .replace(/\/+$/, ''),
    adminToken: (cfg.adminToken !== undefined ? cfg.adminToken : prev.adminToken || '').trim(),
    aliyunAccessKeyId: (
      cfg.aliyunAccessKeyId !== undefined ? cfg.aliyunAccessKeyId : prev.aliyunAccessKeyId || ''
    ).trim(),
    aliyunAccessKeySecret: (
      cfg.aliyunAccessKeySecret !== undefined
        ? cfg.aliyunAccessKeySecret
        : prev.aliyunAccessKeySecret || ''
    ).trim(),
  };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(payload, null, 2), { mode: 0o600 });
  return payload;
}

// ==================== 阿里云 BssOpenApi (2017-12-14) 原生 RPC HMAC-SHA1 签名调用 ====================

/** 阿里云 POP RPC 规范 URL 编码（严格遵循 RFC 3986，空格为 %20，~ 不编码） */
function popEncode(str) {
  return encodeURIComponent(String(str ?? ''))
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A');
}

function callAliyunBssApi(akId, akSecret, action, extraParams = {}) {
  return new Promise((resolve, reject) => {
    const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const params = {
      Format: 'JSON',
      Version: '2017-12-14',
      AccessKeyId: akId,
      SignatureMethod: 'HMAC-SHA1',
      Timestamp: nowIso,
      SignatureVersion: '1.0',
      SignatureNonce: crypto.randomUUID(),
      Action: action,
      ...extraParams,
    };

    const sortedKeys = Object.keys(params).sort();
    const canonicalQuery = sortedKeys
      .map((k) => `${popEncode(k)}=${popEncode(params[k])}`)
      .join('&');
    const stringToSign = `GET&%2F&${popEncode(canonicalQuery)}`;
    const signature = crypto
      .createHmac('sha1', `${akSecret}&`)
      .update(stringToSign, 'utf8')
      .digest('base64');

    const fullPath = `/?Signature=${popEncode(signature)}&${canonicalQuery}`;
    const req = https.get(
      {
        hostname: 'business.aliyuncs.com',
        path: fullPath,
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf-8');
          let parsed = null;
          try {
            parsed = JSON.parse(raw);
          } catch {
            return reject(new Error(`阿里云返回非 JSON 响应 (HTTP ${res.statusCode})`));
          }
          if (res.statusCode >= 400 || (parsed.Code && parsed.Code !== 'Success' && parsed.Code !== '200')) {
            const msg = parsed.Message || parsed.Code || `HTTP ${res.statusCode}`;
            return reject(new Error(`阿里云接口报错：${msg}`));
          }
          resolve(parsed);
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('连接阿里云费用中心超时')));
    req.on('error', (err) => reject(new Error(`网络异常：${err.message}`)));
  });
}

function getPrevBillingCycle(cycle) {
  const [yStr, mStr] = (cycle || '').split('-');
  let y = parseInt(yStr, 10) || new Date().getFullYear();
  let m = parseInt(mStr, 10) || new Date().getMonth() + 1;
  m -= 1;
  if (m <= 0) {
    m = 12;
    y -= 1;
  }
  return `${y}-${String(m).padStart(2, '0')}`;
}

function parseMoney(v) {
  if (v === null || v === undefined) return 0;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}

/** 聚合查询：账户实时余额 + 当月/上月账单总览（按产品分类） + 本月每日花费趋势 */
async function fetchAliyunBillingSummary(billingCycle) {
  const cfg = loadAdminConfig();
  const akId = (cfg.aliyunAccessKeyId || '').trim();
  const akSecret = (cfg.aliyunAccessKeySecret || '').trim();
  if (!akId || !akSecret) {
    return { configured: false };
  }

  const now = new Date();
  const targetCycle =
    billingCycle && /^\d{4}-\d{2}$/.test(billingCycle)
      ? billingCycle
      : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const prevCycle = getPrevBillingCycle(targetCycle);

  const [balRes, curOverviewRes, prevOverviewRes, dailyBillRes] = await Promise.all([
    callAliyunBssApi(akId, akSecret, 'QueryAccountBalance'),
    callAliyunBssApi(akId, akSecret, 'QueryBillOverview', { BillingCycle: targetCycle }),
    callAliyunBssApi(akId, akSecret, 'QueryBillOverview', { BillingCycle: prevCycle }).catch(
      () => null
    ),
    callAliyunBssApi(akId, akSecret, 'DescribeInstanceBill', {
      BillingCycle: targetCycle,
      Granularity: 'DAILY',
      MaxResults: 300,
    }).catch(() => null),
  ]);

  const balData = balRes?.Data || {};
  const balance = {
    availableAmount: parseMoney(balData.AvailableAmount),
    availableCashAmount: parseMoney(balData.AvailableCashAmount),
    creditAmount: parseMoney(balData.CreditAmount),
    mybankCreditAmount: parseMoney(balData.MybankCreditAmount),
    currency: balData.Currency || 'CNY',
  };

  // 解析当月按产品聚合账单
  const rawItems = curOverviewRes?.Data?.Items?.Item || [];
  const productMap = new Map();
  let monthPretax = 0;
  let monthCash = 0;
  let monthDiscount = 0;

  for (const item of rawItems) {
    const pretax = parseMoney(item.PretaxAmount);
    const cash = parseMoney(item.CashAmount) + parseMoney(item.PaymentAmount);
    const gross = parseMoney(item.PretaxGrossAmount);
    const disc =
      parseMoney(item.InvoiceDiscount) +
      parseMoney(item.DeductedByCoupons) +
      parseMoney(item.DeductedByCashCoupons) +
      parseMoney(item.DeductedByPrepaidCard);

    monthPretax += pretax;
    monthCash += parseMoney(item.CashAmount);
    monthDiscount += disc;

    const pname = item.ProductName || item.ProductCode || '其他云服务';
    const pdetail = item.ProductDetail || pname;
    const subType = item.SubscriptionType === 'Subscription' ? '包年包月' : '按量付费';
    const key = `${pname}__${pdetail}__${subType}`;
    const prev = productMap.get(key) || {
      productName: pname,
      productDetail: pdetail,
      subscriptionType: subType,
      pretaxGross: 0,
      discount: 0,
      pretaxAmount: 0,
      cashAmount: 0,
    };
    prev.pretaxGross += gross;
    prev.discount += disc;
    prev.pretaxAmount += pretax;
    prev.cashAmount += parseMoney(item.CashAmount);
    productMap.set(key, prev);
  }

  const products = Array.from(productMap.values())
    .map((p) => ({
      ...p,
      pretaxGross: Number(p.pretaxGross.toFixed(2)),
      discount: Number(p.discount.toFixed(2)),
      pretaxAmount: Number(p.pretaxAmount.toFixed(2)),
      cashAmount: Number(p.cashAmount.toFixed(2)),
    }))
    .sort((a, b) => b.pretaxAmount - a.pretaxAmount);

  // 上月总花费（用于环比展示）
  let prevMonthPretax = 0;
  for (const item of prevOverviewRes?.Data?.Items?.Item || []) {
    prevMonthPretax += parseMoney(item.PretaxAmount);
  }

  // 解析本月每日花费趋势
  const dailyMap = new Map();
  const dailyItems = dailyBillRes?.Data?.Items || [];
  for (const it of dailyItems) {
    const day = it.BillingDate || '';
    if (!day) continue;
    const amt = parseMoney(it.PretaxAmount);
    dailyMap.set(day, (dailyMap.get(day) || 0) + amt);
  }
  const dailyStats = Array.from(dailyMap.entries())
    .map(([date, amount]) => ({ date, amount: Number(amount.toFixed(2)) }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    configured: true,
    billingCycle: targetCycle,
    prevBillingCycle: prevCycle,
    updatedAt: new Date().toLocaleString('zh-CN'),
    balance,
    monthSummary: {
      pretaxAmount: Number(monthPretax.toFixed(2)),
      cashAmount: Number(monthCash.toFixed(2)),
      discountAmount: Number(monthDiscount.toFixed(2)),
      prevMonthPretax: Number(prevMonthPretax.toFixed(2)),
      itemCount: products.length,
    },
    products,
    dailyStats,
  };
}

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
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
ipcMain.handle('aliyun:fetchBilling', async (_e, billingCycle) => {
  try {
    const data = await fetchAliyunBillingSummary(billingCycle);
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err.message || '查询阿里云账单失败' };
  }
});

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

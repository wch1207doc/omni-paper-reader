/**
 * src/utils/nativeBridge.ts — Capacitor 原生能力桥接层（vivo Pad 6 Pro / iPhone 17 Pro Max）
 *
 * 教学说明：
 * 在浏览器里点击 PDF 链接只能靠浏览器内置预览；而在原生安卓平板和 iPhone 上，
 * 我们通过 Capacitor 的 Filesystem + Share 插件：
 * 1. 先把带 JWT 鉴权的云端 PDF / Markdown 论文解析下载到 App 缓存目录；
 * 2. 再一键拉起系统原生「打开方式 / 分享面板」，直接在 vivo Pad 6 Pro 上选择
 *    WPS Office / Adobe Acrobat / Xodo 阅读，或在 iPhone 17 Pro Max 上一键存入「文件」或「图书」阅读。
 */
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { StatusBar, Style } from '@capacitor/status-bar';

export function isNativeCapacitor(): boolean {
  return Capacitor.isNativePlatform();
}

export function getNativePlatform(): 'ios' | 'android' | 'web' {
  const p = Capacitor.getPlatform();
  if (p === 'ios' || p === 'android') return p;
  return 'web';
}

/** 把 ArrayBuffer 安全地分块转为 Base64（避免大 PDF 导致 String.fromCharCode 调用栈溢出） */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** 清理文件名中的非法路径字符 */
function sanitizeFileName(name: string, fallbackExt: string): string {
  const cleaned = (name || 'document')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return `document${fallbackExt}`;
  return cleaned.toLowerCase().endsWith(fallbackExt.toLowerCase())
    ? cleaned
    : `${cleaned}${fallbackExt}`;
}

/**
 * 跨平台打开或分享云端文献（PDF / Markdown）：
 * - 原生 Android / iOS：优先读取本机持久目录 `Directory.Data/papers/` 中的本地缓存（0 流量秒开）；
 *   若尚未缓存则下载一次并持久保存在本机，再唤起系统原生阅读器（WPS / Adobe / 图书 / 文件等）；
 * - 普通浏览器：直接在新标签页打开或下载
 */
export async function openOrShareRemoteFile(
  url: string,
  desiredFileName: string,
  fallbackExt: '.pdf' | '.md',
  onNotify?: (msg: string) => void,
  cacheKey?: string
): Promise<void> {
  if (!isNativeCapacitor()) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }

  const safeName = sanitizeFileName(desiredFileName, fallbackExt);
  const cleanKey = (cacheKey || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36);
  const storedName = cleanKey ? `${cleanKey}_${safeName}` : safeName;
  const relPath = `papers/${storedName}`;

  try {
    let targetUri = '';
    // 1. 先检查本机是否已经缓存过这份文献，若有直接秒开，零服务器带宽消耗！
    try {
      const st = await Filesystem.stat({
        path: relPath,
        directory: Directory.Data,
      });
      if (st && st.uri && (st.size ?? 0) > 256) {
        targetUri = st.uri;
        onNotify?.(`已命中本机缓存，正在秒开「${safeName}」...`);
      }
    } catch {
      // 未缓存，进入首次下载流程
    }

    // 2. 本机无缓存时，从云端下载一次并永久缓存在本机 Data 目录
    if (!targetUri) {
      onNotify?.(`首次打开，正在下载并缓存「${safeName}」到本机...`);
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`下载失败 (${res.status})`);
      }
      const buf = await res.arrayBuffer();
      const base64Data = arrayBufferToBase64(buf);

      const written = await Filesystem.writeFile({
        path: relPath,
        data: base64Data,
        directory: Directory.Data,
        recursive: true,
      });
      targetUri = written.uri;
    }

    await Share.share({
      title: safeName,
      files: [targetUri],
      dialogTitle:
        getNativePlatform() === 'android'
          ? '选择阅读器打开（如 WPS / Adobe Acrobat）'
          : '打开或存储文献',
    });
  } catch (err) {
    // 如果用户主动取消分享面板不提示报错
    const msg = (err as Error)?.message || '';
    if (/cancel/i.test(msg)) return;
    onNotify?.(`调用系统阅读器失败，已改用内置打开：${msg}`);
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/** 查询手机 / 平板本机已缓存的云端 PDF 数量与占用空间 */
export async function getMobilePaperCacheInfo(): Promise<{
  dirPath: string;
  fileCount: number;
  totalBytes: number;
}> {
  if (!isNativeCapacitor()) {
    return { dirPath: '本机应用缓存', fileCount: 0, totalBytes: 0 };
  }
  try {
    const res = await Filesystem.readdir({
      path: 'papers',
      directory: Directory.Data,
    });
    let fileCount = 0;
    let totalBytes = 0;
    for (const item of res.files || []) {
      if (item.type === 'file') {
        fileCount += 1;
        totalBytes += Number(item.size || 0);
      }
    }
    return { dirPath: 'App 内部存储/papers', fileCount, totalBytes };
  } catch {
    return { dirPath: 'App 内部存储/papers', fileCount: 0, totalBytes: 0 };
  }
}

/** 清理手机 / 平板本机已缓存的文献副本（仅删本机，不删云端） */
export async function clearMobilePaperCache(): Promise<{
  deletedCount: number;
  freedBytes: number;
}> {
  if (!isNativeCapacitor()) return { deletedCount: 0, freedBytes: 0 };
  let deletedCount = 0;
  let freedBytes = 0;
  try {
    const res = await Filesystem.readdir({
      path: 'papers',
      directory: Directory.Data,
    });
    for (const item of res.files || []) {
      if (item.type === 'file') {
        freedBytes += Number(item.size || 0);
        await Filesystem.deleteFile({
          path: `papers/${item.name}`,
          directory: Directory.Data,
        });
        deletedCount += 1;
      }
    }
  } catch {
    // ignore
  }
  return { deletedCount, freedBytes };
}

/** 同步 iOS / Android 系统状态栏深浅色与背景色 */
export async function syncNativeStatusBar(isDark: boolean): Promise<void> {
  if (!isNativeCapacitor()) return;
  try {
    await StatusBar.setStyle({ style: isDark ? Style.Dark : Style.Light });
    if (getNativePlatform() === 'android') {
      await StatusBar.setOverlaysWebView({ overlay: false });
      await StatusBar.setBackgroundColor({ color: isDark ? '#14151a' : '#f3f6fb' });
    }
  } catch {
    // 忽略不支持状态栏 API 的环境
  }
}

/** 注册 Android 物理/手势返回键处理（vivo Pad 6 Pro 侧滑返回先回到文献库，不误退 App） */
export function registerAndroidBackHandler(onBack: () => boolean): () => void {
  if (getNativePlatform() !== 'android') return () => {};
  let removed = false;
  const listenerPromise = CapApp.addListener('backButton', ({ canGoBack }) => {
    const handled = onBack();
    if (!handled && !canGoBack) {
      CapApp.minimizeApp();
    }
  });
  return () => {
    if (removed) return;
    removed = true;
    listenerPromise.then((h) => h.remove()).catch(() => {});
  };
}

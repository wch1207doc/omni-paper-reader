/**
 * UpdateModal.tsx — 全端应用内极速更新弹窗
 *
 * 教学说明：
 * 1. Mac / Windows 桌面端（v0.23+）：优先走「⚡ 极速热更新（约 160 KB · 1 秒完成）」！
 *    仅在 Electron 底层外壳需要升级（shellVersion < minShellVersion）时才引导下载完整安装包；
 * 2. 安卓客户端（vivo Pad 6 Pro）：调用原生 `window.AndroidUpdater.downloadAndInstall(url)`，
 *    应用内实时展示进度条并在下完后自动拉起系统安装器；
 * 3. Web / PWA 浏览器端：点击「立即刷新升级」直接强刷生效。
 */
import React, { useEffect, useState } from 'react';
import { ArrowRight, Download, Loader2, RefreshCw, Sparkles, X, Zap } from 'lucide-react';
import { DEFAULT_CLOUD_API_BASE, isElectronEnv, isNativeMobileEnv } from '../api/client';
import { getNativePlatform } from '../utils/nativeBridge';
import { APP_VERSION, compareVersions } from '../version';

declare global {
  interface Window {
    AndroidUpdater?: {
      downloadAndInstall: (apkUrl: string) => void;
      applyHotUpdate?: (bundleUrl: string, targetVersion: string) => void;
      getShellVersion?: () => string;
    };
    __onNativeUpdateProgress?: (pct: number, state: string, msg: string) => void;
  }
}

interface UpdateModalProps {
  latestVersion: string;
  minShellVersion?: string;
  releaseNotes?: string;
  downloadUrl?: string;
  webBundleUrl?: string;
  platformDownloads?: {
    android?: string;
    mac?: string;
    win?: string;
    web_bundle?: string;
  };
  onClose: () => void;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  latestVersion,
  minShellVersion,
  releaseNotes,
  downloadUrl,
  webBundleUrl,
  platformDownloads,
  onClose,
}) => {
  const isDesktop = isElectronEnv();
  const isInstalledApp = isDesktop || isNativeMobileEnv();
  const nativePlat = getNativePlatform();
  const isWin = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

  const [shellVersion, setShellVersion] = useState<string>('');
  const [downloading, setDownloading] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isDesktop && window.scholarflow?.getShellVersion) {
      window.scholarflow
        .getShellVersion()
        .then((v) => setShellVersion(v || ''))
        .catch(() => {});
    } else if (nativePlat === 'android' && window.AndroidUpdater?.getShellVersion) {
      try {
        setShellVersion(window.AndroidUpdater.getShellVersion() || '');
      } catch {
        // ignore
      }
    }
  }, [isDesktop, nativePlat]);

  useEffect(() => {
    window.__onNativeUpdateProgress = (pct, state, msg) => {
      setProgressPct(pct);
      setStatusMsg(msg || '');
      if (state === 'error') {
        setDownloading(false);
        setErrorMsg(msg || '下载更新失败，请稍后重试');
      } else if (state === 'installing') {
        setDownloading(false);
      }
    };
    const offHot = window.scholarflow?.onHotUpdateProgress?.(({ pct, status }) => {
      setProgressPct(pct);
      setStatusMsg(status || '');
    });
    return () => {
      delete window.__onNativeUpdateProgress;
      offHot?.();
    };
  }, []);

  const hotBundleUrl = webBundleUrl || platformDownloads?.web_bundle || '';
  const canDesktopHotUpdate = Boolean(
    isDesktop &&
      window.scholarflow?.applyHotUpdate &&
      hotBundleUrl &&
      (!minShellVersion || !shellVersion || compareVersions(shellVersion, minShellVersion) >= 0)
  );
  const canAndroidHotUpdate = Boolean(
    nativePlat === 'android' &&
      window.AndroidUpdater?.applyHotUpdate &&
      hotBundleUrl &&
      (!minShellVersion || !shellVersion || compareVersions(shellVersion, minShellVersion) >= 0)
  );
  const canInstantHotUpdate = canDesktopHotUpdate || canAndroidHotUpdate;

  // 按当前终端自动匹配最精准的阿里云高速直链安装包
  const resolveTargetUrl = (): string => {
    if (nativePlat === 'android') {
      return platformDownloads?.android || `${DEFAULT_CLOUD_API_BASE}/api/app/download/android`;
    }
    if (isDesktop) {
      if (isWin) return platformDownloads?.win || `${DEFAULT_CLOUD_API_BASE}/api/app/download/win`;
      if (isMac) return platformDownloads?.mac || `${DEFAULT_CLOUD_API_BASE}/api/app/download/mac`;
    }
    return downloadUrl || `${DEFAULT_CLOUD_API_BASE}/api/app/download/auto`;
  };

  const handleFullDownload = () => {
    window.open(resolveTargetUrl(), '_blank', 'noopener,noreferrer');
    onClose();
  };

  const handleAction = async () => {
    setErrorMsg(null);

    // 1. Web / PWA：直接刷新加载最新前端
    if (!isInstalledApp) {
      window.location.reload();
      return;
    }

    // 2. Mac / Windows 桌面端（v0.23+）：执行 ~210KB 一秒极速热更新！
    if (canDesktopHotUpdate && window.scholarflow?.applyHotUpdate) {
      setDownloading(true);
      setProgressPct(5);
      setStatusMsg('正在拉取轻量前端更新包（约 210 KB）...');
      const res = await window.scholarflow.applyHotUpdate(hotBundleUrl, latestVersion);
      if (!res.ok) {
        setDownloading(false);
        setErrorMsg(res.error || '极速热更新失败，请尝试下方完整安装包下载');
      }
      return;
    }

    // 2.5 Android 平板/手机（v0.24+）：应用内免安装热更新（约 210 KB，不唤起系统安装器、不弹未备案密码！）
    if (canAndroidHotUpdate && window.AndroidUpdater?.applyHotUpdate) {
      setDownloading(true);
      setProgressPct(5);
      setStatusMsg('正在拉取轻量免安装更新包（约 210 KB）...');
      window.AndroidUpdater.applyHotUpdate(hotBundleUrl, latestVersion);
      return;
    }

    const targetUrl = resolveTargetUrl();

    // 3. Android (vivo Pad 6 Pro)：应用内原生下载 + 自动拉起系统安装界面！
    if (nativePlat === 'android' && window.AndroidUpdater?.downloadAndInstall) {
      setDownloading(true);
      setProgressPct(2);
      setStatusMsg('准备下载更新包...');
      window.AndroidUpdater.downloadAndInstall(targetUrl);
      return;
    }

    // 4. 需要升级底层外壳时的完整安装包下载
    handleFullDownload();
  };

  return (
    <div
      onClick={() => {
        if (!downloading) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-2xl p-6 space-y-5 safe-bottom"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-blue-600/15 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                发现新版本可更新
              </h3>
              <div className="mt-1 inline-flex items-center gap-1.5 text-xs font-mono">
                <span className="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                  v{APP_VERSION}
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-zinc-400" />
                <span className="px-2 py-0.5 rounded-md bg-blue-600 text-white font-semibold">
                  v{latestVersion}
                </span>
                {canInstantHotUpdate && (
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-sans font-medium">
                    ⚡ 极速免安装热更
                  </span>
                )}
              </div>
            </div>
          </div>
          {!downloading && (
            <button
              onClick={onClose}
              className="p-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-4 rounded-2xl bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/80 dark:border-zinc-700/70 text-xs text-zinc-700 dark:text-zinc-200 leading-6 whitespace-pre-wrap max-h-52 overflow-y-auto">
          {releaseNotes?.trim() || '包含体验优化、问题修复与最新功能升级，建议尽快更新到最新版本。'}
        </div>

        {/* 应用内下载实时进度条 */}
        {(downloading || progressPct > 0) && !errorMsg && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-600 dark:text-zinc-300">{statusMsg || '正在下载...'}</span>
              <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">
                {progressPct}%
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
              <div
                className="h-full bg-blue-600 rounded-full transition-all duration-150"
                style={{ width: `${Math.max(4, progressPct)}%` }}
              />
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
            {errorMsg}
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-center gap-2.5">
            <button
              disabled={downloading}
              onClick={onClose}
              className="flex-1 py-2.5 rounded-xl bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 text-xs font-medium disabled:opacity-50 transition-colors"
            >
              稍后再说
            </button>
            <button
              disabled={downloading}
              onClick={handleAction}
              className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60 transition-colors"
            >
              {downloading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>更新中 {progressPct}%</span>
                </>
              ) : canInstantHotUpdate ? (
                <>
                  <Zap className="w-3.5 h-3.5" />
                  <span>极速热更新（约 210 KB）</span>
                </>
              ) : isInstalledApp ? (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {nativePlat === 'android' ? '立即应用内更新' : '下载完整安装包'}
                  </span>
                </>
              ) : (
                <>
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>立即刷新升级</span>
                </>
              )}
            </button>
          </div>

          {canInstantHotUpdate && !downloading && (
            <button
              type="button"
              onClick={handleFullDownload}
              className="w-full text-center text-[11px] text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300 transition-colors py-0.5"
            >
              {nativePlat === 'android'
                ? '或下载完整 APK 安装包（5.4 MB）'
                : '或下载完整离线安装包（~100 MB）'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

/**
 * UpdateModal.tsx — 全端应用内更新弹窗（支持安卓平板/手机应用内带进度条下载并自动拉起安装）
 *
 * 教学说明：
 * 1. 安卓客户端（vivo Pad 6 Pro）：调用原生 `window.AndroidUpdater.downloadAndInstall(url)`，
 *    直接从你的阿里云服务器高速下载 `.apk`、实时展示进度条并在下完后自动弹出系统安装器；
 * 2. Mac / Windows 客户端：点击「立即下载新版」直接从阿里云服务器高速下载对应平台安装包，不跳 GitHub；
 * 3. Web / PWA 浏览器端：点击「立即刷新升级」直接强刷生效。
 */
import React, { useEffect, useState } from 'react';
import { ArrowRight, Download, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { DEFAULT_CLOUD_API_BASE, isElectronEnv, isNativeMobileEnv } from '../api/client';
import { getNativePlatform } from '../utils/nativeBridge';
import { APP_VERSION } from '../version';

declare global {
  interface Window {
    AndroidUpdater?: {
      downloadAndInstall: (apkUrl: string) => void;
    };
    __onNativeUpdateProgress?: (pct: number, state: string, msg: string) => void;
  }
}

interface UpdateModalProps {
  latestVersion: string;
  releaseNotes?: string;
  downloadUrl?: string;
  platformDownloads?: {
    android?: string;
    mac?: string;
    win?: string;
  };
  onClose: () => void;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  latestVersion,
  releaseNotes,
  downloadUrl,
  platformDownloads,
  onClose,
}) => {
  const isInstalledApp = isElectronEnv() || isNativeMobileEnv();
  const nativePlat = getNativePlatform();
  const isWin = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

  const [downloading, setDownloading] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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
    return () => {
      delete window.__onNativeUpdateProgress;
    };
  }, []);

  // 按当前终端自动匹配最精准的阿里云高速直链安装包
  const resolveTargetUrl = (): string => {
    if (nativePlat === 'android') {
      return platformDownloads?.android || `${DEFAULT_CLOUD_API_BASE}/api/app/download/android`;
    }
    if (isElectronEnv()) {
      if (isWin) return platformDownloads?.win || `${DEFAULT_CLOUD_API_BASE}/api/app/download/win`;
      if (isMac) return platformDownloads?.mac || `${DEFAULT_CLOUD_API_BASE}/api/app/download/mac`;
    }
    return downloadUrl || `${DEFAULT_CLOUD_API_BASE}/api/app/download/auto`;
  };

  const handleAction = () => {
    setErrorMsg(null);

    // 1. Web / PWA：直接刷新加载最新前端
    if (!isInstalledApp) {
      window.location.reload();
      return;
    }

    const targetUrl = resolveTargetUrl();

    // 2. Android (vivo Pad 6 Pro)：应用内原生下载 + 自动拉起系统安装界面！
    if (nativePlat === 'android' && window.AndroidUpdater?.downloadAndInstall) {
      setDownloading(true);
      setProgressPct(2);
      setStatusMsg('准备下载更新包...');
      window.AndroidUpdater.downloadAndInstall(targetUrl);
      return;
    }

    // 3. Mac / Windows / 旧壳回退：直连阿里云高速下载安装包
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
    onClose();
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
                <span>下载中 {progressPct}%</span>
              </>
            ) : isInstalledApp ? (
              <>
                <Download className="w-3.5 h-3.5" />
                <span>
                  {nativePlat === 'android' ? '立即应用内更新' : '高速下载新版'}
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
      </div>
    </div>
  );
};

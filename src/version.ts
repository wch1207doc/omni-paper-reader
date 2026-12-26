/**
 * src/version.ts — 全端统一版本号定义与语义化版本比较工具
 *
 * 教学说明：
 * 从 0.1 起步，五端（Mac / Windows / vivo Pad 安卓 / iPhone iOS / Web）统一以 APP_VERSION 为准；
 * 每次启动静默请求云端 `/api/system/info` 对比 `appVersion`，有新版本才弹窗提示，无更新完全静默。
 */
export const APP_VERSION = '0.23.1';

/** 比较两个点分版本号（如 "0.2" vs "0.1"、"0.10" vs "0.2"）：a > b 返回 1，相等返回 0，a < b 返回 -1 */
export function compareVersions(a: string, b: string): number {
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

/** 判断远端最新版本号是否高于当前客户端版本 */
export function hasNewerVersion(latestVersion?: string | null, current = APP_VERSION): boolean {
  if (!latestVersion) return false;
  return compareVersions(latestVersion, current) > 0;
}

/**
 * AccountView.tsx — 独立全页式「个人账号与安全」管理页面
 *
 * 教学说明：
 * 按用户需求重构为独立页面（替代原弹窗形式），在 Mac、Windows、vivo Pad 6 Pro 13.3"
 * 与 iPhone 17 Pro Max 上均拥有宽敞舒适的排版：
 * 1. 顶部展示个人资料卡（头像、用户名、绑定邮箱、注册日期、云端文献/文件夹/词库/快译统计）+ 一键全量同步；
 * 2. 安全设置区：在线修改登录密码；
 * 3. 账号切换与危险操作区：
 *    - 「更换 / 退出当前账号」必须经过二次确认弹窗；
 *    - 「永久注销账号」必须先输入当前密码 + 再经高危二次确认弹窗双重把关，绝防误触。
 */
import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  CheckCircle2,
  Cloud,
  FolderKanban,
  Globe,
  KeyRound,
  Laptop,
  Loader2,
  LogOut,
  Mail,
  MessageSquareText,
  Monitor,
  Power,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Tablet,
  Trash2,
} from 'lucide-react';
import { api, updateSavedAccountPassword } from '../api/client';
import { AuthUser, UserDeviceSession } from '../types';
import { APP_VERSION } from '../version';

interface AccountViewProps {
  user: AuthUser;
  paperCount: number;
  folderCount: number;
  glossaryCount: number;
  textHistoryCount: number;
  syncing: boolean;
  onSyncAll: () => Promise<void>;
  onRequestLogout: () => void;
  onRequestDeleteAccount: (password: string) => void;
  onNotify: (msg: string) => void;
}

export const AccountView: React.FC<AccountViewProps> = ({
  user,
  paperCount,
  folderCount,
  glossaryCount,
  textHistoryCount,
  syncing,
  onSyncAll,
  onRequestLogout,
  onRequestDeleteAccount,
  onNotify,
}) => {
  // 修改密码表单
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdError, setPwdError] = useState<string | null>(null);

  // 注销账号密码输入
  const [deletePwd, setDeletePwd] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // 多端登录设备列表
  const [sessions, setSessions] = useState<UserDeviceSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [kickingId, setKickingId] = useState<string | null>(null);

  const loadSessions = async () => {
    setLoadingSessions(true);
    try {
      const res = await api.fetchSessions();
      setSessions(res.sessions || []);
    } catch {
      // ignore
    } finally {
      setLoadingSessions(false);
    }
  };

  useEffect(() => {
    loadSessions();
  }, [user.id]);

  const handleKickDevice = async (sess: UserDeviceSession) => {
    if (!window.confirm(`确定要强制下线设备「${sess.deviceName}」吗？该设备需重新输入密码登录。`)) {
      return;
    }
    setKickingId(sess.id);
    try {
      await api.revokeSession(sess.id);
      setSessions((prev) => prev.filter((s) => s.id !== sess.id));
      onNotify(`已将「${sess.deviceName}」远程下线`);
    } catch (err) {
      onNotify(`远程下线失败：${(err as Error).message}`);
    } finally {
      setKickingId(null);
    }
  };

  const renderPlatformIcon = (platform: string) => {
    const p = (platform || '').toLowerCase();
    if (p === 'macos') return <Laptop className="w-4 h-4 text-blue-600 dark:text-blue-400" />;
    if (p === 'windows') return <Monitor className="w-4 h-4 text-sky-600 dark:text-sky-400" />;
    if (p === 'android') return <Tablet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />;
    if (p === 'ios') return <Smartphone className="w-4 h-4 text-purple-600 dark:text-purple-400" />;
    return <Globe className="w-4 h-4 text-amber-600 dark:text-amber-400" />;
  };

  const initialChar = (user.username || 'U').slice(0, 1).toUpperCase();

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdError(null);
    if (!oldPwd || !newPwd) {
      setPwdError('请填写当前密码与新密码');
      return;
    }
    if (newPwd.length < 6) {
      setPwdError('新密码长度至少为 6 位');
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdError('两次输入的新密码不一致');
      return;
    }
    setPwdBusy(true);
    try {
      await api.changePassword(oldPwd, newPwd);
      updateSavedAccountPassword(user.username, newPwd);
      setOldPwd('');
      setNewPwd('');
      setConfirmPwd('');
      onNotify('登录密码已修改成功，本机记住的密码也已同步更新');
    } catch (err) {
      setPwdError((err as Error).message || '修改密码失败，请检查当前密码');
    } finally {
      setPwdBusy(false);
    }
  };

  const handleSubmitDelete = (e: React.FormEvent) => {
    e.preventDefault();
    setDeleteError(null);
    if (!deletePwd.trim()) {
      setDeleteError('请先输入当前账号密码，再点击永久注销');
      return;
    }
    // 交给根组件弹出高危二次确认弹窗，避免误触直接删号
    onRequestDeleteAccount(deletePwd);
  };

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col app-canvas transition-colors duration-200">
      {/* 顶部标题栏 */}
      <header className="app-drag h-14 shrink-0 px-4 sm:px-6 flex items-center justify-between gap-3 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            个人账号与安全
          </h1>
          <span className="hidden sm:inline text-xs font-mono text-zinc-400">v{APP_VERSION}</span>
        </div>

        <button
          disabled={syncing}
          onClick={onSyncAll}
          className="app-no-drag inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-sm disabled:opacity-60 transition-colors"
        >
          {syncing ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}
          <span>{syncing ? '正在同步...' : '同步最新云端数据'}</span>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="max-w-4xl mx-auto space-y-5 text-sm">
          {/* 卡片 1：个人账号资料与云端资产总览 */}
          <section className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-16 h-16 rounded-2xl bg-blue-600 text-white font-bold text-2xl flex items-center justify-center shrink-0 shadow-md">
                  {initialChar}
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-xl font-bold text-zinc-900 dark:text-zinc-100 truncate">
                      {user.username}
                    </h2>
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-medium">
                      <Cloud className="w-3 h-3" />
                      <span>五端云同步已开启</span>
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
                    <span className="inline-flex items-center gap-1.5">
                      <Mail className="w-3.5 h-3.5" />
                      <span>{user.email || '未绑定邮箱'}</span>
                    </span>
                    {user.createdAt && (
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5" />
                        <span>注册于 {user.createdAt}</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <button
                onClick={onRequestLogout}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-100 text-xs font-semibold transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>更换 / 退出账号</span>
              </button>
            </div>

            {/* 云端资产概览四宫格 */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
              <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/70 dark:border-zinc-700/60">
                <div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                  <FolderKanban className="w-3.5 h-3.5 text-blue-500" />
                  <span>云端文献</span>
                </div>
                <div className="mt-1 text-xl font-bold font-mono text-zinc-900 dark:text-zinc-100">
                  {paperCount}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/70 dark:border-zinc-700/60">
                <div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                  <FolderKanban className="w-3.5 h-3.5 text-purple-500" />
                  <span>自定义文件夹</span>
                </div>
                <div className="mt-1 text-xl font-bold font-mono text-zinc-900 dark:text-zinc-100">
                  {folderCount}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/70 dark:border-zinc-700/60">
                <div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                  <BookOpen className="w-3.5 h-3.5 text-emerald-500" />
                  <span>个人术语词库</span>
                </div>
                <div className="mt-1 text-xl font-bold font-mono text-zinc-900 dark:text-zinc-100">
                  {glossaryCount}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/70 dark:border-zinc-700/60">
                <div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                  <MessageSquareText className="w-3.5 h-3.5 text-amber-500" />
                  <span>文本快译历史</span>
                </div>
                <div className="mt-1 text-xl font-bold font-mono text-zinc-900 dark:text-zinc-100">
                  {textHistoryCount}
                </div>
              </div>
            </div>
          </section>

          {/* 卡片 1.5：当前账号在各端的登录设备与实时在线状态 */}
          <section className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  <Monitor className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>当前已登录设备（多端同步状态）</span>
                  <span className="px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-400 text-xs font-mono">
                    {sessions.filter((s) => s.isOnline).length} 台在线 / 共 {sessions.length} 台
                  </span>
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  实时展示你的账号在 Mac、Windows、vivo Pad、iPhone 或浏览器上的登录状态，可随时一键远程下线其他设备。
                </p>
              </div>
              <button
                type="button"
                disabled={loadingSessions}
                onClick={loadSessions}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200 disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingSessions ? 'animate-spin' : ''}`} />
                <span>刷新设备</span>
              </button>
            </div>

            {sessions.length === 0 ? (
              <div className="text-xs text-zinc-400 py-4 text-center">
                {loadingSessions ? '正在加载已登录设备...' : '暂无设备会话记录'}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {sessions.map((sess) => (
                  <div
                    key={sess.id}
                    className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                      sess.isCurrent
                        ? 'bg-blue-500/5 border-blue-500/40'
                        : 'bg-zinc-50 dark:bg-zinc-800/60 border-zinc-200/80 dark:border-zinc-700/60'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-700 flex items-center justify-center shrink-0 mt-0.5">
                        {renderPlatformIcon(sess.platform)}
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                            {sess.deviceName}
                          </span>
                          {sess.isCurrent && (
                            <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white text-[10px] font-medium">
                              当前设备
                            </span>
                          )}
                          {sess.isOnline ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              在线
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-zinc-200/80 dark:bg-zinc-700 text-zinc-500 dark:text-zinc-300 text-[10px] font-medium">
                              离线待机
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-400 font-mono truncate">
                          {sess.appVersion ? `v${sess.appVersion} · ` : ''}
                          {sess.ipAddress || 'IP 未知'} · 活跃 {sess.lastActiveAt}
                        </div>
                      </div>
                    </div>

                    {!sess.isCurrent && (
                      <button
                        type="button"
                        disabled={kickingId === sess.id}
                        onClick={() => handleKickDevice(sess)}
                        title="强制该设备退出登录"
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-900/50 bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 text-[11px] font-medium disabled:opacity-50 transition-colors"
                      >
                        <Power className="w-3 h-3" />
                        <span>{kickingId === sess.id ? '下线中' : '下线'}</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* 卡片 2：修改登录密码 */}
            <section className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 shadow-sm space-y-4">
              <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>修改登录密码</span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-5">
                密码采用 bcrypt 加盐哈希存储，修改后你在其他设备上重新登录时需使用新密码。
              </p>

              <form onSubmit={handleChangePassword} className="space-y-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                    当前密码
                  </label>
                  <input
                    type="password"
                    value={oldPwd}
                    onChange={(e) => setOldPwd(e.target.value)}
                    placeholder="请输入当前登录密码"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                    新密码（至少 6 位）
                  </label>
                  <input
                    type="password"
                    value={newPwd}
                    onChange={(e) => setNewPwd(e.target.value)}
                    placeholder="请输入新密码"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                    确认新密码
                  </label>
                  <input
                    type="password"
                    value={confirmPwd}
                    onChange={(e) => setConfirmPwd(e.target.value)}
                    placeholder="请再次输入新密码"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                  />
                </div>

                {pwdError && (
                  <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
                    {pwdError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={pwdBusy}
                  className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60 transition-colors"
                >
                  {pwdBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>保存新密码</span>
                </button>
              </form>
            </section>

            {/* 卡片 3：退出切换账号 & 永久注销账号（均带严格二次确认） */}
            <section className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-red-200/70 dark:border-red-900/40 shadow-sm flex flex-col justify-between space-y-5">
              {/* 更换账号 */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  <LogOut className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>更换或退出登录</span>
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-5">
                  退出当前账号后不会删除任何云端文献与设置，可随时重新登录或切换其他账号。
                </p>
                <button
                  onClick={onRequestLogout}
                  className="w-full py-2.5 rounded-xl border border-blue-200 dark:border-blue-800/60 bg-blue-500/10 hover:bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出当前账号（需二次确认）</span>
                </button>
              </div>

              {/* 永久注销 */}
              <form
                onSubmit={handleSubmitDelete}
                className="pt-4 border-t border-zinc-100 dark:border-zinc-800 space-y-3"
              >
                <div className="flex items-center gap-2 text-sm font-bold text-red-600 dark:text-red-400">
                  <ShieldAlert className="w-4 h-4" />
                  <span>危险区域：永久注销账号</span>
                </div>
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 flex items-start gap-2 text-xs text-red-700 dark:text-red-300 leading-5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    注销后将彻底清除账号「{user.username}」在云端的全部文献、译文 PDF、词库、笔记与加密 API Key，绝对无法找回！
                  </span>
                </div>

                <input
                  type="password"
                  value={deletePwd}
                  onChange={(e) => {
                    setDeletePwd(e.target.value);
                    if (deleteError) setDeleteError(null);
                  }}
                  placeholder="请输入当前账号密码以验证身份"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-red-300 dark:border-red-800/80 text-sm focus:outline-none focus:ring-2 focus:ring-red-500/40"
                />

                {deleteError && (
                  <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
                    {deleteError}
                  </div>
                )}

                <button
                  type="submit"
                  className="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-semibold shadow-sm inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>永久注销账号（需二次确认）</span>
                </button>
              </form>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};

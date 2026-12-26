/**
 * AuthView.tsx — 全端云端账号登录 / 注册界面（支持仿 QQ 记住账号密码与一键快速切换）
 *
 * 教学说明：
 * 1. 服务器地址已默认固定指向官方云端（DEFAULT_CLOUD_API_BASE），普通用户完全无需手动填写；
 *    仅在底部保留极简的「高级：自建服务器」折叠入口供自部署场景使用。
 * 2. 仿 QQ 登录记忆：
 *    - 勾选「记住账号和密码」后自动保存在本机设备本地存储，下次退出/重开自动填入；
 *    - 点击用户名右侧下拉箭头（或上方快捷头像列表）可一键切换本机登录过的任意账号，支持一键直登或移除记忆。
 * 3. 注册模式严格校验「用户名 + 必填邮箱 + 密码」，并保持外层 `h-full overflow-y-auto`
 *    确保在 iPhone / 平板小屏与弹出软键盘时流畅滚动。
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Cloud,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  LogIn,
  Mail,
  User,
  X,
} from 'lucide-react';
import {
  api,
  DEFAULT_CLOUD_API_BASE,
  getApiBase,
  getSavedAccounts,
  LOCAL_API_BASE,
  removeSavedAccount,
  saveAccountCredential,
  SavedAccountEntry,
  setApiBase,
  setAuthToken,
} from '../api/client';
import { AuthUser } from '../types';
import { APP_VERSION } from '../version';

interface AuthViewProps {
  onAuthenticated: (user: AuthUser) => void;
}

const AVATAR_COLORS = [
  'bg-blue-600',
  'bg-emerald-600',
  'bg-violet-600',
  'bg-amber-600',
  'bg-rose-600',
  'bg-cyan-600',
];

function getAvatarBg(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

export const AuthView: React.FC<AuthViewProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [serverUrl, setServerUrl] = useState<string>(() => {
    const current = getApiBase();
    if (!current || current === LOCAL_API_BASE) {
      return DEFAULT_CLOUD_API_BASE;
    }
    return current;
  });
  const [showCustomServer, setShowCustomServer] = useState(false);

  const [savedAccounts, setSavedAccounts] = useState<SavedAccountEntry[]>(() => getSavedAccounts());
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const [username, setUsername] = useState(() => getSavedAccounts()[0]?.account || '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(() => getSavedAccounts()[0]?.password || '');
  const [rememberAccount, setRememberAccount] = useState(true);
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const onOutsideClick = (ev: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(ev.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutsideClick);
    return () => document.removeEventListener('mousedown', onOutsideClick);
  }, []);

  const performLoginWith = async (targetAccount: string, targetPassword: string) => {
    setErrorMsg(null);
    const targetUrl = (showCustomServer ? serverUrl : serverUrl || DEFAULT_CLOUD_API_BASE).trim();
    const normalized = setApiBase(targetUrl || DEFAULT_CLOUD_API_BASE);
    setServerUrl(normalized);

    setSubmitting(true);
    try {
      const res = await api.login(targetAccount.trim(), targetPassword);
      if (rememberAccount) {
        setSavedAccounts(
          saveAccountCredential({
            account: targetAccount.trim(),
            username: res.user.username || targetAccount.trim(),
            email: res.user.email || '',
            password: targetPassword,
          })
        );
      }
      setAuthToken(res.accessToken);
      onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg((err as Error).message || '请求失败，请检查账号信息与网络连接');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const targetUrl = (showCustomServer ? serverUrl : serverUrl || DEFAULT_CLOUD_API_BASE).trim();
    const normalized = setApiBase(targetUrl || DEFAULT_CLOUD_API_BASE);
    setServerUrl(normalized);

    const trimmedUser = username.trim();
    const trimmedEmail = email.trim();

    if (!trimmedUser) {
      setErrorMsg(mode === 'register' ? '请输入用户名' : '请输入用户名或邮箱');
      return;
    }

    if (mode === 'register') {
      if (!trimmedEmail) {
        setErrorMsg('请输入邮箱地址（必填）');
        return;
      }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
        setErrorMsg('邮箱格式不正确，请检查后再提交');
        return;
      }
    }

    if (!password || password.length < 6) {
      setErrorMsg('密码长度至少为 6 位');
      return;
    }

    if (mode === 'login') {
      await performLoginWith(trimmedUser, password);
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.register(trimmedUser, password, trimmedEmail);
      if (rememberAccount) {
        setSavedAccounts(
          saveAccountCredential({
            account: res.user.username || trimmedUser,
            username: res.user.username || trimmedUser,
            email: res.user.email || trimmedEmail,
            password,
          })
        );
      }
      setAuthToken(res.accessToken);
      onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg((err as Error).message || '请求失败，请检查账号信息与网络连接');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePickSavedAccount = (item: SavedAccountEntry) => {
    setMode('login');
    setUsername(item.username || item.account);
    setPassword(item.password);
    setRememberAccount(true);
    setErrorMsg(null);
    setDropdownOpen(false);
  };

  const handleRemoveSaved = (e: React.MouseEvent, item: SavedAccountEntry) => {
    e.stopPropagation();
    const next = removeSavedAccount(item.username || item.account);
    setSavedAccounts(next);
    if (
      username.trim().toLowerCase() === (item.username || item.account).trim().toLowerCase() ||
      username.trim().toLowerCase() === item.account.trim().toLowerCase()
    ) {
      setUsername(next[0]?.username || '');
      setPassword(next[0]?.password || '');
    }
  };

  return (
    <div className="h-full w-full app-canvas overflow-y-auto safe-top safe-bottom">
      <div className="min-h-full w-full flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md rounded-3xl bg-white/95 dark:bg-zinc-900/95 border border-zinc-200/90 dark:border-zinc-800 shadow-2xl p-6 sm:p-8 space-y-5 my-4">
          {/* 顶部品牌区 */}
          <div className="flex flex-col items-center text-center space-y-2.5">
            <img
              src="./app-icon.png"
              alt="全能文献阅读工具"
              className="w-16 h-16 rounded-2xl shadow-md border border-black/5 dark:border-white/10"
            />
            <div>
              <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">
                全能文献阅读工具
              </h1>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                Mac · Windows · vivo Pad · iPhone 全端云同步
              </p>
            </div>
          </div>

          {/* 登录 / 注册切换胶囊 */}
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-800">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMsg(null);
              }}
              className={`py-2 rounded-lg text-sm font-semibold transition-all ${
                mode === 'login'
                  ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-sm'
                  : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              登录账号
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setUsername('');
                setPassword('');
                setErrorMsg(null);
              }}
              className={`py-2 rounded-lg text-sm font-semibold transition-all ${
                mode === 'register'
                  ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-sm'
                  : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              注册新账号
            </button>
          </div>

          {/* 仿 QQ 本机已记住账号快捷头像条（仅登录模式且有记住账号时显示） */}
          {mode === 'login' && savedAccounts.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>本机已记住账号（点击填入，点右侧图标一键直登）</span>
              </div>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {savedAccounts.map((acc) => {
                  const selected =
                    username.trim().toLowerCase() === (acc.username || acc.account).toLowerCase();
                  const initial = (acc.username || acc.account || 'U').slice(0, 1).toUpperCase();
                  return (
                    <div
                      key={`${acc.username}:${acc.account}`}
                      onClick={() => handlePickSavedAccount(acc)}
                      className={`group shrink-0 inline-flex items-center gap-2 pl-2 pr-1.5 py-1.5 rounded-xl border cursor-pointer transition-all ${
                        selected
                          ? 'bg-blue-500/10 border-blue-500/50 text-blue-700 dark:text-blue-300'
                          : 'bg-zinc-50 dark:bg-zinc-800/80 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <span
                        className={`w-6 h-6 rounded-lg ${getAvatarBg(acc.username || acc.account)} text-white text-xs font-bold flex items-center justify-center shrink-0`}
                      >
                        {initial}
                      </span>
                      <span className="text-xs font-semibold max-w-[92px] truncate">
                        {acc.username || acc.account}
                      </span>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePickSavedAccount(acc);
                          performLoginWith(acc.username || acc.account, acc.password);
                        }}
                        title="一键直接登录"
                        className="p-1 rounded-md hover:bg-blue-500/20 text-blue-600 dark:text-blue-400 transition-colors"
                      >
                        <LogIn className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleRemoveSaved(e, acc)}
                        title="从此设备移除记住的密码"
                        className="p-0.5 rounded-md hover:bg-red-500/15 text-zinc-400 hover:text-red-500 transition-colors"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4 text-sm">
            <div className="space-y-1 relative" ref={dropdownRef}>
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5" />
                <span>{mode === 'register' ? '用户名（2~32 位）*' : '用户名或邮箱'}</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={mode === 'register' ? '设置用户名（支持中英文/数字）' : '输入用户名或邮箱'}
                  className={`w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40 ${
                    mode === 'login' && savedAccounts.length > 0 ? 'pr-10' : ''
                  }`}
                />
                {mode === 'login' && savedAccounts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setDropdownOpen((v) => !v)}
                    title="选择本机记住的账号"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60 transition-colors"
                  >
                    <ChevronDown
                      className={`w-4 h-4 transition-transform ${dropdownOpen ? 'rotate-180' : ''}`}
                    />
                  </button>
                )}
              </div>

              {/* 仿 QQ 下拉选择已记住的账号列表 */}
              {mode === 'login' && dropdownOpen && savedAccounts.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-xl overflow-hidden py-1">
                  {savedAccounts.map((acc) => {
                    const initial = (acc.username || acc.account || 'U').slice(0, 1).toUpperCase();
                    return (
                      <div
                        key={`drop:${acc.username}:${acc.account}`}
                        onClick={() => handlePickSavedAccount(acc)}
                        className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`w-7 h-7 rounded-lg ${getAvatarBg(acc.username || acc.account)} text-white text-xs font-bold flex items-center justify-center shrink-0`}
                          >
                            {initial}
                          </span>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                              {acc.username || acc.account}
                            </div>
                            <div className="text-[11px] text-zinc-400 truncate">
                              {acc.email || `上次登录 ${acc.lastLoginAt}`}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => handleRemoveSaved(e, acc)}
                          title="忘记此账号"
                          className="p-1 rounded-md text-zinc-400 hover:text-red-500 hover:bg-red-500/10"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {mode === 'register' && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5" />
                  <span>邮箱 *</span>
                </label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="请输入常用邮箱（如 name@example.com）"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5" />
                <span>密码（至少 6 位）*</span>
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请输入密码"
                  className="w-full px-3.5 pr-10 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  title={showPassword ? '隐藏密码' : '显示密码'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* 记住账号密码复选框（仅保存在当前设备，方便免输入切换） */}
            <label className="flex items-center gap-2 cursor-pointer text-xs text-zinc-600 dark:text-zinc-300 select-none">
              <input
                type="checkbox"
                checked={rememberAccount}
                onChange={(e) => setRememberAccount(e.target.checked)}
                className="w-4 h-4 rounded accent-blue-600"
              />
              <span>记住账号和密码（保存在本设备，下次免输入）</span>
            </label>

            {/* 高级自建服务器地址默认隐藏，普通用户直连官方固定服务器 */}
            {showCustomServer && (
              <div className="space-y-1 pt-1">
                <label className="text-xs font-medium text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-blue-500" />
                  <span>自建服务器地址</span>
                </label>
                <input
                  type="text"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder={DEFAULT_CLOUD_API_BASE}
                  className="w-full px-3.5 py-2 rounded-xl bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
              </div>
            )}

            {errorMsg && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm shadow-sm disabled:opacity-60 inline-flex items-center justify-center gap-2 transition-colors"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{mode === 'register' ? '正在注册...' : '正在登录...'}</span>
                </>
              ) : (
                <>
                  <Cloud className="w-4 h-4" />
                  <span>{mode === 'register' ? '注册并进入文献库' : '登录并同步数据'}</span>
                </>
              )}
            </button>
          </form>

          <div className="pt-3 border-t border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[11px] text-zinc-400 font-mono">
              全端云同步 · v{APP_VERSION}
            </span>

            <button
              type="button"
              onClick={() => setShowCustomServer((v) => !v)}
              className="text-[11px] text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300 transition-colors"
            >
              {showCustomServer ? '收起服务器设置' : '高级：自建服务器'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

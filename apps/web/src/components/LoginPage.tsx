import { useState } from 'react';
import { api, ApiRequestError } from '../api.js';

interface LoginPageProps {
  onLoggedIn: () => void;
  /** 从链接进来但令牌失效时的说明 */
  notice?: string | null;
}

type Mode = 'login' | 'register';

export default function LoginPage({ onLoggedIn, notice }: LoginPageProps) {
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [displayName, setDisplayName] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 备用入口：邮箱一次性链接
  const [linkEmail, setLinkEmail] = useState('');
  const [devLink, setDevLink] = useState<string | null>(null);
  const [token, setToken] = useState('');

  const switchMode = (next: Mode): void => {
    setMode(next);
    setError(null);
    setPassword('');
    setPassword2('');
  };

  const submit = async (): Promise<void> => {
    const mail = email.trim();
    if (!mail) {
      setError('请填邮箱');
      return;
    }
    if (!password) {
      setError('请填密码');
      return;
    }
    if (mode === 'register') {
      if (password.length < 8) {
        setError('密码至少 8 位');
        return;
      }
      if (password !== password2) {
        setError('两次输入的密码不一致');
        return;
      }
    }

    setBusy(true);
    setError(null);
    try {
      if (mode === 'register') {
        await api.register(mail, password, displayName.trim() || undefined);
      } else {
        await api.login(mail, password);
      }
      onLoggedIn();
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : '操作失败，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  const sendLink = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setDevLink(null);
    try {
      const r = await api.requestMagicLink(linkEmail.trim() || email.trim());
      if (r.devLink) setDevLink(r.devLink);
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  const verify = async (raw: string): Promise<void> => {
    const t = raw.includes('token=') ? decodeURIComponent(raw.split('token=')[1] ?? '') : raw;
    setBusy(true);
    setError(null);
    try {
      await api.verifyToken(t);
      onLoggedIn();
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : '登录失败');
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    'mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-400';

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-7 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-800">家谱</h1>
        <p className="mt-1 text-sm text-slate-500">
          {mode === 'login' ? '登录后进入你的族谱' : '注册一个账号，开始建谱'}
        </p>

        {notice && (
          <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
            {notice}
          </p>
        )}

        <div className="mt-5 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-sm">
          <button
            type="button"
            onClick={() => switchMode('login')}
            className={
              mode === 'login'
                ? 'rounded-md bg-white py-1.5 font-medium text-slate-800 shadow-sm'
                : 'rounded-md py-1.5 text-slate-500'
            }
          >
            登录
          </button>
          <button
            type="button"
            onClick={() => switchMode('register')}
            className={
              mode === 'register'
                ? 'rounded-md bg-white py-1.5 font-medium text-slate-800 shadow-sm'
                : 'rounded-md py-1.5 text-slate-500'
            }
          >
            注册
          </button>
        </div>

        <label className="mt-5 block text-sm text-slate-600">
          邮箱
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="username"
            className={inputCls}
          />
        </label>

        <label className="mt-3 block text-sm text-slate-600">
          密码
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && mode === 'login') void submit();
            }}
            placeholder={mode === 'register' ? '至少 8 位' : '你的密码'}
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
            className={inputCls}
          />
        </label>

        {mode === 'register' && (
          <>
            <label className="mt-3 block text-sm text-slate-600">
              再输一次密码
              <input
                type="password"
                value={password2}
                onChange={(e) => setPassword2(e.target.value)}
                autoComplete="new-password"
                className={inputCls}
              />
            </label>
            <label className="mt-3 block text-sm text-slate-600">
              昵称（可选）
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit();
                }}
                placeholder="比如 李承安"
                className={inputCls}
              />
            </label>
          </>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => void submit()}
          className="mt-5 w-full rounded-md bg-blue-600 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? '处理中…' : mode === 'login' ? '登录' : '注册并进入'}
        </button>

        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

        <details className="mt-5 border-t border-slate-100 pt-4 text-xs text-slate-500">
          <summary className="cursor-pointer">忘了密码 / 不想设密码？用邮箱链接登录</summary>

          <div className="mt-3 flex gap-2">
            <input
              value={linkEmail}
              onChange={(e) => setLinkEmail(e.target.value)}
              placeholder={email || 'you@example.com'}
              className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-xs"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void sendLink()}
              className="rounded bg-slate-700 px-3 py-1.5 text-xs text-white disabled:opacity-50"
            >
              发链接
            </button>
          </div>

          {devLink && (
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3">
              <p className="text-[11px] text-amber-700">开发模式未真实发信，下面是登录链接：</p>
              <button
                type="button"
                onClick={() => void verify(devLink)}
                className="mt-2 w-full rounded bg-amber-600 px-2 py-1.5 text-xs text-white"
              >
                直接登录
              </button>
              <p className="mt-2 break-all text-[11px] text-amber-600">{devLink}</p>
            </div>
          )}

          <div className="mt-4">
            <p>已有令牌？手动粘贴</p>
            <input
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="粘贴完整链接或 token"
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={() => void verify(token)}
              className="mt-2 rounded bg-slate-700 px-3 py-1.5 text-xs text-white"
            >
              使用该令牌登录
            </button>
          </div>
        </details>
      </div>
    </div>
  );
}

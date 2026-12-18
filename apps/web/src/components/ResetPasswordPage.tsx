import { useState } from 'react';
import { api, ApiRequestError } from '../api.js';

interface ResetPasswordPageProps {
  token: string;
}

/** 点开邮件里的重置链接（/?reset=<token>）后进入的设置新密码页 */
export default function ResetPasswordPage({ token }: ResetPasswordPageProps) {
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (): Promise<void> => {
    if (password.length < 8) {
      setErr('密码至少 8 位');
      return;
    }
    if (password !== password2) {
      setErr('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await api.resetPassword(token, password);
      setDone(true);
    } catch (e) {
      setErr(e instanceof ApiRequestError ? e.message : '重置失败，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    'mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-400';

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-7 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-800">设置新密码</h1>
        {done ? (
          <>
            <p className="mt-2 text-sm text-emerald-700">
              密码已重置并登录成功，其他设备上的旧登录已全部失效。
            </p>
            <button
              type="button"
              onClick={() => {
                window.location.href = '/';
              }}
              className="mt-5 w-full rounded-md bg-blue-600 py-2 text-sm font-medium text-white"
            >
              进入我的族谱
            </button>
          </>
        ) : (
          <>
            <p className="mt-1 text-sm text-slate-500">设置后会用新密码直接登录。</p>
            <label className="mt-5 block text-sm text-slate-600">
              新密码（至少 8 位）
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                className={inputCls}
              />
            </label>
            <label className="mt-3 block text-sm text-slate-600">
              再输一次新密码
              <input
                type="password"
                value={password2}
                onChange={(e) => setPassword2(e.target.value)}
                autoComplete="new-password"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit();
                }}
                className={inputCls}
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit()}
              className="mt-5 w-full rounded-md bg-blue-600 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {busy ? '提交中…' : '确认新密码'}
            </button>
            {err && <p className="mt-3 text-sm text-red-600">{err}</p>}
            <button
              type="button"
              onClick={() => {
                window.location.href = '/';
              }}
              className="mt-3 w-full text-center text-xs text-slate-400 underline"
            >
              返回登录页
            </button>
          </>
        )}
      </div>
    </div>
  );
}
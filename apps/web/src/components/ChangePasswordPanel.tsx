import { useState } from 'react';
import { api, ApiRequestError } from '../api.js';

interface ChangePasswordPanelProps {
  onClose: () => void;
  /** 嵌入账号面板时不再重复显示标题和关闭按钮 */
  embedded?: boolean;
}

/** 已登录改密：验当前密码 → 设新密码；改完其他设备全部下线 */
export default function ChangePasswordPanel({ onClose, embedded = false }: ChangePasswordPanelProps) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [next2, setNext2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (): Promise<void> => {
    if (!next || next.length < 8) {
      setErr('新密码至少 8 位');
      return;
    }
    if (next !== next2) {
      setErr('两次输入的新密码不一致');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await api.changePassword(current, next);
      setDone(true);
      setCurrent('');
      setNext('');
      setNext2('');
    } catch (e) {
      setErr(e instanceof ApiRequestError ? e.message : '修改失败，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    'mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-blue-400';

  return (
    <div>
      {!embedded && (
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">修改密码</h2>
          <button type="button" onClick={onClose} className="text-xs text-slate-500">
            关闭
          </button>
        </div>
      )}

      {done ? (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
          密码已更新，其他设备已自动退出登录。
        </div>
      ) : (
        <>
          <label className="block text-xs text-slate-600">
            当前密码（从未设过密码可留空）
            <input
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
              className={inputCls}
            />
          </label>
          <label className="mt-3 block text-xs text-slate-600">
            新密码（8–128 位）
            <input
              type="password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              autoComplete="new-password"
              className={inputCls}
            />
          </label>
          <label className="mt-3 block text-xs text-slate-600">
            再输一次新密码
            <input
              type="password"
              value={next2}
              onChange={(e) => setNext2(e.target.value)}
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
            className="mt-4 w-full rounded-md bg-blue-600 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? '保存中…' : '确认修改'}
          </button>
          <p className="mt-2 text-[11px] text-slate-400">修改后，其他设备上的登录会自动失效。</p>
        </>
      )}

      {err && <p className="mt-3 text-xs text-red-600">{err}</p>}
    </div>
  );
}
import { useState } from 'react';
import { api, ApiRequestError } from '../api.js';
import ChangePasswordPanel from './ChangePasswordPanel.js';

interface AccountPanelProps {
  onClose: () => void;
  onDeleted: () => void;
}

/** 账号面板：数据导出、账号注销、法律文档入口 */
export default function AccountPanel({ onClose, onDeleted }: AccountPanelProps) {
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const doExport = async (): Promise<void> => {
    setExporting(true);
    setErr(null);
    setExportMsg(null);
    try {
      await api.downloadAccountExport();
      setExportMsg('已开始下载 JSON 数据文件（含账号下所有族谱、人物、关系和同意记录）。');
    } catch (e) {
      setErr(e instanceof ApiRequestError ? e.message : '导出失败，请稍后再试');
    } finally {
      setExporting(false);
    }
  };

  const doDelete = async (): Promise<void> => {
    if (confirmText !== '注销账号') {
      setErr('请输入“注销账号”以确认');
      return;
    }
    setDeleting(true);
    setErr(null);
    try {
      await api.deleteAccount(password, confirmText);
      onDeleted();
    } catch (e) {
      setErr(e instanceof ApiRequestError ? e.message : '注销失败，请稍后再试');
    } finally {
      setDeleting(false);
    }
  };

  const inputCls =
    'mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-blue-400';

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">账号与数据</h2>
        <button type="button" onClick={onClose} className="text-xs text-slate-500">
          关闭
        </button>
      </div>

      <section className="rounded-md border border-slate-200 p-3">
        <h3 className="text-xs font-semibold text-slate-700">导出我的数据</h3>
        <p className="mt-1 text-[11px] leading-5 text-slate-500">
          下载 JSON 文件，包含你的账号资料、同意的协议版本、名下所有族谱、人物、关系、配偶和已发消息。不包含密码哈希。
        </p>
        <button
          type="button"
          disabled={exporting}
          onClick={() => void doExport()}
          className="mt-2 w-full rounded-md bg-blue-600 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {exporting ? '正在打包…' : '下载我的数据'}
        </button>
        {exportMsg && <p className="mt-2 text-[11px] text-emerald-700">{exportMsg}</p>}
      </section>

      <section className="mt-3 rounded-md border border-slate-200 p-3">
        <h3 className="text-xs font-semibold text-slate-700">修改密码</h3>
        <div className="mt-2">
          <ChangePasswordPanel embedded onClose={onClose} />
        </div>
      </section>

      <section className="mt-3 rounded-md border border-red-200 bg-red-50/50 p-3">
        <h3 className="text-xs font-semibold text-red-700">注销账号</h3>
        <p className="mt-1 text-[11px] leading-5 text-slate-600">
          注销后不可恢复：你名下的族谱、人物、关系、配偶、头像文件、分享链接、匹配记录、关联和账号本身都会被删除；
          已融合到他人族谱里的副本归对方所有，不会随之删除。建议先导出数据。
        </p>
        <label className="mt-2 block text-xs text-slate-600">
          当前密码（未设置过密码可留空）
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            className={inputCls}
          />
        </label>
        <label className="mt-2 block text-xs text-slate-600">
          请输入“注销账号”确认
          <input
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder="注销账号"
            className={inputCls}
          />
        </label>
        <button
          type="button"
          disabled={deleting || confirmText !== '注销账号'}
          onClick={() => void doDelete()}
          className="mt-2 w-full rounded-md bg-red-600 py-1.5 text-sm font-medium text-white disabled:opacity-40"
        >
          {deleting ? '正在注销…' : '永久注销账号'}
        </button>
      </section>

      {err && <p className="mt-3 text-xs text-red-600">{err}</p>}

      <p className="mt-4 text-center text-[11px] text-slate-400">
        <a href="/legal/terms.html" target="_blank" rel="noreferrer" className="underline">
          用户协议
        </a>
        {' · '}
        <a href="/legal/privacy.html" target="_blank" rel="noreferrer" className="underline">
          隐私政策
        </a>
      </p>
    </div>
  );
}
import { useCallback, useEffect, useState } from 'react';
import { api, ApiRequestError } from '../api.js';
import type { TreeShareDto } from '../api.js';

interface TreeSharePanelProps {
  treeId: string;
  onClose: () => void;
}

/**
 * 树 owner 的只读分享面板：生成 / 复制 / 重新生成 / 撤销。
 * 分享链接打开后是不登录也能看的只读图谱，联系方式等隐私字段不会展示。
 */
export default function TreeSharePanel({ treeId, onClose }: TreeSharePanelProps) {
  const [share, setShare] = useState<TreeShareDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr(null);
    setShare(null);
    setCopied(false);
    api
      .getTreeShare(treeId)
      .then((r) => {
        if (alive) setShare(r.share);
      })
      .catch((e) => {
        if (alive) setErr(e instanceof ApiRequestError ? e.message : '加载分享状态失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [treeId]);

  const create = async (): Promise<void> => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.createTreeShare(treeId);
      setShare(r.share);
      setCopied(false);
    } catch (e) {
      setErr(e instanceof ApiRequestError ? e.message : '生成失败');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (): Promise<void> => {
    setBusy(true);
    setErr(null);
    try {
      await api.revokeTreeShare(treeId);
      setShare(null);
      setCopied(false);
    } catch (e) {
      setErr(e instanceof ApiRequestError ? e.message : '撤销失败');
    } finally {
      setBusy(false);
    }
  };

  const url = share ? `${window.location.origin}/?share=${share.token}` : '';

  const copy = async (): Promise<void> => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setErr('复制失败，请手动选中链接复制');
    }
  };

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">只读分享</h2>
        <button type="button" onClick={onClose} className="text-xs text-slate-500">
          关闭
        </button>
      </div>

      <p className="text-xs leading-relaxed text-slate-600">
        拿到链接的人<strong>不用登录</strong>就能查看这棵族谱（只能看，不能改）。
        电话、住址、邮箱、个人简介、备注等隐私信息不会展示。
      </p>

      {loading ? (
        <p className="mt-4 text-xs text-slate-400">正在读取分享状态…</p>
      ) : share ? (
        <>
          <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-2">
            <input
              readOnly
              value={url}
              onFocus={(e) => e.target.select()}
              className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-700"
            />
            <button
              type="button"
              onClick={() => void copy()}
              className="mt-2 w-full rounded bg-blue-600 py-1.5 text-xs font-medium text-white"
            >
              {copied ? '已复制 ✓' : '复制链接'}
            </button>
            <p className="mt-2 text-[11px] text-slate-400">
              {share.expiresAt
                ? `有效期至 ${new Date(share.expiresAt.replace(' ', 'T') + 'Z').toLocaleString('zh-CN', { hour12: false })}`
                : '长期有效，直到手动撤销'}
            </p>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void create()}
            className="mt-3 w-full rounded border border-slate-300 py-1.5 text-xs text-slate-700 disabled:opacity-50"
          >
            重新生成（旧链接立即失效）
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void revoke()}
            className="mt-2 w-full rounded border border-red-200 py-1.5 text-xs text-red-600 disabled:opacity-50"
          >
            撤销分享
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => void create()}
          className="mt-4 w-full rounded bg-blue-600 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {busy ? '生成中…' : '生成分享链接'}
        </button>
      )}

      {err && <p className="mt-3 text-xs text-red-600">{err}</p>}
    </div>
  );
}
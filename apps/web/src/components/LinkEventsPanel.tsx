import { useState } from 'react';
import { api } from '../api.js';
import type { LinkEventDto, TreeLinkDto } from '../api.js';

interface Props {
  treeId: string;
  links: TreeLinkDto[];
  events: LinkEventDto[];
  onChanged: () => void;
}

const KIND_LABEL: Record<LinkEventDto['kind'], string> = {
  new_person: '新增人物',
  field_change: '字段修改',
  deletion: '删除人物',
  new_relation: '新增关系',
  remove_relation: '解除关系',
};

const FIELD_LABEL: Record<string, string> = {
  name: '姓名',
  birth_year: '出生年',
  birth_month: '出生月',
  native_place: '籍贯',
  /** 改名前的历史留痕字段 */
  city: '籍贯',
  gender: '性别',
  email: '邮箱',
  address: '详细地址',
  phone: '联系电话',
  bio: '个人简介',
  is_alive: '状态',
  note: '备注',
  photo: '照片',
  parent: '父/母',
  spouse: '配偶',
  spouses: '配偶',
};

/** 布尔型字段存成 1/0，展示时换成中文 */
function valueText(field: string | null, v: string | null): string {
  if (v === null || v === '') return '空';
  if (field === 'is_alive') return v === '1' ? '在世' : '离世';
  return v;
}

/**
 * 「待办事宜」里的同步变动一节：关联族谱的增量待办。
 * 数据由 App 统一加载（与顶栏角标同源），这里只负责展示与接受/忽略/解除。
 * notify 模式下只提示，接受才落到本树。
 */
export default function LinkEventsPanel({ treeId, links, events, onChanged }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const act = async (id: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(id);
    setErr(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : '操作失败');
    } finally {
      setBusy(null);
    }
  };

  if (links.length === 0) return null;

  return (
    <div className="mt-4">
      <div className="mb-2 text-xs font-medium text-slate-500">同步变动</div>

      <div className="mb-3 space-y-1.5">
        {links.map((l) => (
          <div
            key={l.id}
            className="flex items-center justify-between rounded border border-slate-200 px-2 py-1.5 text-[11px]"
          >
            <span className="text-slate-700">与《{l.peerTitle}》保持同步</span>
            <button
              type="button"
              className="text-slate-400 hover:text-red-600"
              onClick={() => void act(l.id, () => api.revokeTreeLink(l.id, treeId))}
            >
              解除
            </button>
          </div>
        ))}
      </div>

      {err && <p className="mb-2 text-[11px] text-red-600">{err}</p>}

      {events.length === 0 && (
        <p className="py-4 text-center text-xs text-slate-400">对方没有新的变化</p>
      )}

      <ul className="space-y-2">
        {events.map((e) => (
          <li key={e.id} className="rounded border border-slate-200 p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-800">{e.personName}</span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] ${
                  e.conflict
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {KIND_LABEL[e.kind] ?? e.kind}
                {e.conflict ? ' · 双方都改过' : ''}
              </span>
            </div>

            {e.kind === 'field_change' && (
              <div className="mt-1 text-[11px] text-slate-600">
                {FIELD_LABEL[e.field ?? ''] ?? e.field}：
                <span className="text-slate-400">{valueText(e.field, e.oldValue)}</span>
                {' → '}
                <span className="text-slate-800">{valueText(e.field, e.newValue)}</span>
              </div>
            )}

            {e.kind === 'new_relation' && (
              <div className="mt-1 text-[11px] text-slate-600">
                {FIELD_LABEL[e.field ?? ''] ?? e.field}：{e.newValue ?? ''}
              </div>
            )}

            <div className="mt-1 text-[10px] text-slate-400">来自《{e.fromTreeTitle}》</div>

            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={busy === e.id}
                onClick={() => void act(e.id, () => api.acceptLinkEvent(e.id, treeId))}
                className="flex-1 rounded bg-slate-800 py-1 text-[11px] text-white disabled:opacity-40"
              >
                接受
              </button>
              <button
                type="button"
                disabled={busy === e.id}
                onClick={() => void act(e.id, () => api.ignoreLinkEvent(e.id, treeId))}
                className="flex-1 rounded border border-slate-300 py-1 text-[11px] text-slate-600 disabled:opacity-40"
              >
                忽略
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
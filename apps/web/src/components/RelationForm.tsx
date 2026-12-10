import { useMemo, useState } from 'react';
import type { PersonDto, RelationDto } from '../api.js';

interface RelationFormProps {
  persons: PersonDto[];
  relations: RelationDto[];
  /** 预选的主体人物 */
  presetA?: string;
  /** 换人就替换：oldId 为 null 表示新增，newId 为 null 表示清空 */
  onReplace: (personId: string, oldId: string | null, newId: string | null) => Promise<void>;
  onCancel: () => void;
}

/**
 * 编辑关系：现在只负责「父/母」。
 * 配偶已改为人物的附属属性，在「编辑人物」里填写，不在这里处理。
 */
export default function RelationForm({
  persons,
  relations,
  presetA,
  onReplace,
  onCancel,
}: RelationFormProps) {
  const { parentsOf, childrenOf } = useMemo(() => {
    const parents = new Map<string, string[]>();
    const children = new Map<string, string[]>();
    const push = (m: Map<string, string[]>, k: string, v: string): void => {
      const arr = m.get(k);
      if (arr) {
        if (!arr.includes(v)) arr.push(v);
      } else {
        m.set(k, [v]);
      }
    };
    for (const r of relations) {
      if (r.kind === 'parent') {
        push(parents, r.aId, r.bId);
        push(children, r.bId, r.aId);
      } else if (r.kind === 'child') {
        push(children, r.aId, r.bId);
        push(parents, r.bId, r.aId);
      }
    }
    return { parentsOf: parents, childrenOf: children };
  }, [relations]);

  const [aId, setAId] = useState(presetA ?? persons[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existingParents = useMemo(() => parentsOf.get(aId) ?? [], [parentsOf, aId]);

  /** 自己的全部后代（含隔代），不许把儿孙设成父母 */
  const descendants = useMemo(() => {
    const out = new Set<string>();
    const stack = [...(childrenOf.get(aId) ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (out.has(cur)) continue;
      out.add(cur);
      stack.push(...(childrenOf.get(cur) ?? []));
    }
    return out;
  }, [childrenOf, aId]);

  const parentPool = useMemo(
    () =>
      persons
        .filter((p) => p.id !== aId && !descendants.has(p.id))
        .sort((x, y) => x.name.localeCompare(y.name, 'zh-Hans-CN')),
    [persons, aId, descendants],
  );

  const run = async (oldId: string | null, newId: string | null): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await onReplace(aId, oldId, newId);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px] leading-relaxed text-slate-600">
        父母选一位：下拉框里就是当前的父/母，换成别人会自动替换掉旧的。
        配偶请在「编辑人物」里填写。子女不用录，由父母反查得到。
      </p>

      <label className="block text-xs text-slate-600">
        人物
        <select
          value={aId}
          onChange={(e) => setAId(e.target.value)}
          className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          {persons.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}（{p.birthYear}·{p.nativePlace}）
            </option>
          ))}
        </select>
      </label>

      <div className="rounded-md border border-slate-200 p-2.5">
        <div className="mb-2 text-xs font-medium text-slate-700">父母</div>
        <select
          value={existingParents[0] ?? ''}
          disabled={busy}
          onChange={(e) => void run(existingParents[0] ?? null, e.target.value || null)}
          className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm disabled:bg-slate-50"
        >
          <option value="">（未设置父母）</option>
          {parentPool.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}（{p.birthYear}·{p.nativePlace}）
            </option>
          ))}
        </select>
      </div>

      {error && <p className="text-xs text-red-600">{error}</p>}

      <button
        type="button"
        onClick={onCancel}
        className="w-full rounded-md border border-slate-300 py-1.5 text-sm text-slate-600"
      >
        关闭
      </button>
    </div>
  );
}

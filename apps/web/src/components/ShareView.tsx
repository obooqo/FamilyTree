import { useMemo, useState } from 'react';
import type { PersonDto, PublicShareDto } from '../api.js';
import TreeCanvas from '../tree/TreeCanvas.js';
import { buildTree } from '../tree/build-tree.js';
import type { TreeNode } from '../tree/types.js';

const GENDER_TEXT: Record<TreeNode['gender'], string> = {
  male: '男',
  female: '女',
  unknown: '未知',
};

/** 公开投影 → 画布需要的 PersonDto（隐私字段一律补空，服务端根本没发） */
function toPersonDto(p: PublicShareDto['persons'][number]): PersonDto {
  return {
    id: p.id,
    name: p.name,
    birthYear: p.birthYear,
    birthMonth: p.birthMonth,
    nativePlace: p.nativePlace,
    gender: p.gender,
    email: null,
    address: null,
    bio: null,
    phone: null,
    alive: p.alive,
    note: null,
    photoUrl: null,
    spouses: p.spouses,
  };
}

interface ShareViewProps {
  data: PublicShareDto;
}

/** 只读分享页：凭链接匿名查看一棵族谱，无任何编辑入口 */
export default function ShareView({ data }: ShareViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const persons = useMemo(() => data.persons.map(toPersonDto), [data.persons]);
  const personById = useMemo(() => new Map(persons.map((p) => [p.id, p])), [persons]);

  const { roots, orphans } = useMemo(
    () => buildTree(persons, data.relations),
    [persons, data.relations],
  );

  /** 点击配偶节点 = 选中它属于的那个人（与主人账号页一致） */
  const nodeByPersonId = useMemo(() => {
    const m = new Map<string, TreeNode>();
    const walk = (n: TreeNode): void => {
      m.set(n.id, n);
      for (const c of n.children) walk(c);
    };
    roots.forEach(walk);
    for (const o of orphans) m.set(o.id, o);
    return m;
  }, [roots, orphans]);

  const handleSelect = (node: TreeNode | null): void => {
    if (!node) {
      setSelectedId(null);
      return;
    }
    const owner = node.ownerId ? nodeByPersonId.get(node.ownerId) : node;
    setSelectedId((owner ?? node).id);
  };

  const detail = selectedId ? (personById.get(selectedId) ?? null) : null;

  const detailBody = !detail ? (
        <p className="py-8 text-center text-xs text-slate-400">点击树上的节点查看详情</p>
      ) : (
        <>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            {detail.name}
            <span
              className={
                'rounded px-1.5 py-0.5 text-[11px] font-normal ' +
                (detail.alive
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-slate-100 text-slate-500')
              }
            >
              {detail.alive ? '在世' : '离世'}
            </span>
          </h2>
          <dl className="mt-3 space-y-2 text-sm">
            <Row label="性别" value={GENDER_TEXT[detail.gender]} />
            <Row
              label="出生"
              value={
                detail.birthMonth
                  ? `${detail.birthYear} 年 ${detail.birthMonth} 月`
                  : `${detail.birthYear} 年`
              }
            />
            <Row label="籍贯" value={detail.nativePlace} />
          </dl>
          <p className="mt-4 text-[11px] text-slate-400">
            这是只读分享视图，联系方式等隐私信息不对外展示。
          </p>
        </>
      );

  return (
    <div className="flex h-full flex-col bg-slate-50 text-slate-800">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-200 bg-white px-3 py-2 md:px-5 md:py-2.5">
        <div className="flex min-w-0 items-center gap-2 md:gap-3">
          <h1 className="truncate text-sm font-semibold md:text-base">{data.tree.title}</h1>
          <span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-500">只读分享</span>
        </div>
        <span className="text-[11px] text-slate-400 md:text-xs">由 FamilyTree 族谱分享 · 仅供查看</span>
      </header>

      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1">
          {persons.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-400">
              这个族谱还没有人物
            </div>
          ) : (
            <TreeCanvas
              roots={roots}
              selectedId={selectedId}
              onSelect={handleSelect}
              unparentedIds={roots.length > 1 ? new Set(roots.map((r) => r.id)) : new Set<string>()}
            />
          )}
          <div className="absolute bottom-3 left-3 max-w-[85%] text-[11px] text-slate-400 md:max-w-[70%]">
            <span className="hidden md:inline">滚轮缩放 · 拖拽平移 · 点击节点展开收起</span>
            <span className="md:hidden">双指缩放 · 单指拖拽 · 点节点展开收起</span>
          </div>
        </main>

        {/* 桌面端：右侧详情栏 */}
        <aside className="hidden w-72 shrink-0 overflow-y-auto border-l border-slate-200 bg-white p-3 md:block">
          {detailBody}
        </aside>
      </div>

      {/* 移动端：选中人物时从底部滑出详情卡 */}
      {detail && (
        <div className="fixed inset-x-0 bottom-0 z-40 max-h-[62vh] overflow-y-auto rounded-t-2xl border-t border-slate-200 bg-white p-4 pb-6 shadow-2xl md:hidden">
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="mb-1 ml-auto block text-xs text-slate-500"
          >
            收起 ✕
          </button>
          {detailBody}
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="shrink-0 text-slate-500">{label}</dt>
      <dd className="break-all text-right text-slate-800">{value}</dd>
    </div>
  );
}
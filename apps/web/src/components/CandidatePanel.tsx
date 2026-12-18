import { useEffect, useState } from 'react';
import { api, ApiRequestError } from '../api.js';
import type { CandidateDto } from '../api.js';
import MessageThread from './MessageThread.js';

interface CandidatePanelProps {
  candidates: CandidateDto[];
  onChanged: () => void;
  /** clues=我搜出的线索（可融合+等待对方）；requests=别人请求与我融合（待办事宜用） */
  variant?: 'clues' | 'requests';
}

type Group = 'awaiting' | 'waiting' | 'open';

function groupOf(c: CandidateDto): Group {
  if (c.awaitingMe) return 'awaiting';
  if (c.iConfirmed && !c.peerConfirmed) return 'waiting';
  return 'open';
}

const GROUP_TITLE: Record<Group, string> = {
  awaiting: '对方请求与你融合',
  waiting: '已确认，等待对方',
  open: '可融合的族谱（始祖位置可能重合）',
};

export default function CandidatePanel({ candidates, onChanged, variant = 'clues' }: CandidatePanelProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [thread, setThread] = useState<CandidateDto | null>(null);

  // 提示只停几秒，别一直挂在那儿跟后来的结果打架
  useEffect(() => {
    if (!notice) return undefined;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const act = async (c: CandidateDto, kind: 'confirm' | 'dismiss'): Promise<void> => {
    setBusyId(c.id);
    setError(null);
    setNotice(null);
    try {
      if (kind === 'confirm') {
        const r = await api.confirmCandidate(c.id);
        if (!r.linked && r.pending) {
          setNotice('已记录你的确认，需要对方也确认后才会生效');
        } else if (r.linked) {
          setNotice('已合并为同一人');
        }
      } else {
        await api.dismissCandidate(c.id);
        setNotice('已忽略，这条不再出现在你的列表；再点「刷新」可以找回来');
      }
      onChanged();
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  const groups: Group[] = variant === 'requests' ? ['awaiting'] : ['waiting', 'open'];
  const buckets: Record<Group, CandidateDto[]> = {
    awaiting: candidates.filter((c) => groupOf(c) === 'awaiting'),
    waiting: candidates.filter((c) => groupOf(c) === 'waiting'),
    open: candidates.filter((c) => groupOf(c) === 'open'),
  };

  // 融合请求视图：没有待我拍板的请求时整块不渲染，空态由「待办事宜」统一给出
  if (variant === 'requests' && buckets.awaiting.length === 0) return null;

  if (variant === 'clues' && buckets.waiting.length + buckets.open.length === 0) {
    return (
      <p className="px-1 py-6 text-center text-xs text-slate-400">
        暂无族人线索。录入更多人物后，点上方「刷新」比一次。
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {error && <p className="text-xs text-red-600">{error}</p>}
      {notice && (
        <p className="rounded bg-emerald-50 px-2 py-1.5 text-xs text-emerald-700">{notice}</p>
      )}

      {groups.map((g) => {
        const list = buckets[g];
        if (list.length === 0) return null;
        return (
          <div key={g}>
            <div className="mb-2 flex items-center gap-2">
              <span
                className={`text-xs font-medium ${
                  g === 'awaiting' ? 'text-amber-700' : 'text-slate-500'
                }`}
              >
                {GROUP_TITLE[g]}
              </span>
              <span className="rounded-full bg-slate-100 px-1.5 text-[10px] text-slate-500">
                {list.length}
              </span>
            </div>
            <div className="space-y-3">
              {list.map((c) => (
                <Card
                  key={c.id}
                  c={c}
                  group={g}
                  busy={busyId === c.id}
                  onAct={(kind) => void act(c, kind)}
                  onOpenThread={() => setThread(c)}
                />
              ))}
            </div>
          </div>
        );
      })}

      {thread && (
        <MessageThread
          candidateId={thread.id}
          title={`${thread.a.name}（${thread.a.treeTitle}） ≈ ${thread.b.name}（${thread.b.treeTitle}）`}
          onClose={() => setThread(null)}
        />
      )}
    </div>
  );
}

function Card({
  c,
  group,
  busy,
  onAct,
  onOpenThread,
}: {
  c: CandidateDto;
  group: Group;
  busy: boolean;
  onAct: (kind: 'confirm' | 'dismiss') => void;
  onOpenThread: () => void;
}) {
  const ring =
    group === 'awaiting'
      ? 'border-amber-300 bg-amber-50/40'
      : group === 'waiting'
        ? 'border-slate-200 bg-slate-50/60'
        : 'border-slate-200';

  return (
    <div className={`rounded-lg border p-3 ${ring}`}>
      <div className="mb-2 flex items-center gap-1.5">
        <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs font-medium text-blue-700">
          可信度 {c.score}
        </span>
        {c.chainVerified && (
          <span
            title="两边的亲属关系互相对得上，不只是姓名相似"
            className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700"
          >
            关系链印证
          </span>
        )}
        {c.scope === 'root' && (
          <span
            title="一边是某棵树的始祖，确认后两棵树融合成一棵大树"
            className="rounded bg-purple-50 px-1.5 py-0.5 text-[10px] font-medium text-purple-700"
          >
            始祖融合
          </span>
        )}
        <span className="flex-1" />
        {c.isMine && <span className="text-[10px] text-slate-400">跨账号</span>}
      </div>

      <div className="flex items-center gap-2 text-sm">
        <Side p={c.a} />
        <span className="text-xs text-slate-400">≈</span>
        <Side p={c.b} />
      </div>

      <ul className="mt-2 space-y-0.5">
        {c.reasons.map((r, i) => (
          <li
            key={i}
            className={`text-[11px] ${r.startsWith('两边') ? 'text-emerald-700' : 'text-slate-500'}`}
          >
            · {r}
          </li>
        ))}
      </ul>

      {group === 'waiting' ? (
        <p className="mt-2 rounded bg-slate-100 px-2 py-1 text-[11px] text-slate-500">
          等对方在各自账号里确认后自动合并
        </p>
      ) : (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onAct('confirm')}
            className={`flex-1 rounded py-1 text-xs text-white disabled:opacity-50 ${
              group === 'awaiting' ? 'bg-amber-600' : 'bg-blue-600'
            }`}
          >
            {group === 'awaiting' ? '同意合体' : '确认为同一人'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onAct('dismiss')}
            className="rounded border border-slate-300 px-3 py-1 text-xs text-slate-600 disabled:opacity-50"
          >
            忽略
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={onOpenThread}
        className="mt-1.5 w-full rounded border border-slate-200 py-1 text-[11px] text-slate-500 hover:bg-slate-50"
      >
        私信沟通
      </button>
    </div>
  );
}

function Side({ p }: { p: CandidateDto['a'] }) {
  return (
    <div
      className={`min-w-0 flex-1 rounded px-2 py-1.5 ${
        p.isMine ? 'bg-blue-50' : 'bg-slate-50'
      }`}
    >
      <div className="flex items-center gap-1">
        <span className="truncate text-[10px] text-slate-400">{p.treeTitle}</span>
        {p.isMine && (
          <span className="shrink-0 rounded bg-blue-100 px-1 text-[9px] text-blue-700">你的</span>
        )}
      </div>
      <div className="truncate font-medium text-slate-800">{p.name}</div>
      <div className="text-[11px] text-slate-500">
        {p.birthYear} · {p.nativePlace}
      </div>
    </div>
  );
}

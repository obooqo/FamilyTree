import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { api, ApiRequestError } from './api.js';
import type {
  CandidateDto,
  ConsolidationDto,
  LinkEventDto,
  MatchStatusDto,
  PersonDto,
  PersonInput,
  RelationDto,
} from './api.js';
import CandidatePanel from './components/CandidatePanel.js';
import LinkEventsPanel from './components/LinkEventsPanel.js';
import LoginPage from './components/LoginPage.js';
import PersonForm from './components/PersonForm.js';
import RelationForm from './components/RelationForm.js';
import TreeCanvas from './tree/TreeCanvas.js';
import { buildTree } from './tree/build-tree.js';
import type { TreeNode } from './tree/types.js';

type PanelMode =
  | 'detail'
  | 'addPerson'
  | 'editPerson'
  | 'addRelation'
  | 'deletePerson'
  | 'candidates'
  | 'links';

interface TreeSummary {
  id: string;
  title: string;
  visibility: string;
}

const GENDER_TEXT: Record<TreeNode['gender'], string> = {
  male: '男',
  female: '女',
  unknown: '未知',
};

export default function App() {
  const [booting, setBooting] = useState(true);
  const [email, setEmail] = useState<string | null>(null);
  /** 从链接进来但令牌失效时的提示，避免用户以为自己的数据没了 */
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [trees, setTrees] = useState<TreeSummary[]>([]);
  const [treeId, setTreeId] = useState<string | null>(null);
  const [persons, setPersons] = useState<PersonDto[]>([]);
  const [relations, setRelations] = useState<RelationDto[]>([]);
  const [selected, setSelected] = useState<TreeNode | null>(null);
  const [panel, setPanel] = useState<PanelMode>('detail');
  const [candidates, setCandidates] = useState<CandidateDto[]>([]);
  const [consolidations, setConsolidations] = useState<ConsolidationDto[]>([]);
  const [linkEvents, setLinkEvents] = useState<LinkEventDto[]>([]);
  const [newTreeTitle, setNewTreeTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** 当前这棵族谱的加载状态：加载中 / 加载失败，避免把「失败」画成「空谱」 */
  const [loadingTree, setLoadingTree] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  /** 寻找族人：哪几棵树今天还能找、上次结果 */
  const [matchStatus, setMatchStatus] = useState<MatchStatusDto | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [matchMenuOpen, setMatchMenuOpen] = useState(false);

  /** 加载登录态 */
  const boot = useCallback(async () => {
    try {
      // 支持直接点邮件/开发链接里的 ?token=xxx 完成登录
      const url = new URL(window.location.href);
      const urlToken = url.searchParams.get('token');
      if (urlToken) {
        try {
          await api.verifyToken(urlToken);
          setLoginNotice(null);
        } catch {
          // 令牌一次性：过期/已用过就退回登录页，并说清楚原因，
          // 免得用户看到一个空白页面以为族谱数据没了
          setLoginNotice(
            '这个登录链接已失效（一次性，可能已经用过）。族谱数据没有丢，重新登录就能看到；重新获取一封即可。',
          );
        }
        url.searchParams.delete('token');
        window.history.replaceState({}, '', `${url.pathname}${url.search}`);
      }

      const me = await api.me();
      setEmail(me.email);
      const ts = await api.listTrees();
      setTrees(ts);
      if (ts.length > 0) setTreeId(ts[0]?.id ?? null);
    } catch {
      setEmail(null);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  /** 加载选中树的数据；keepSelection=true 时保留当前选中的人物 */
  const loadTree = useCallback(async (id: string, keepSelection = false) => {
    setErr(null);
    setTreeError(null);
    setLoadingTree(true);
    try {
      const [ps, rs, cs] = await Promise.all([
        api.listPersons(id),
        api.listRelations(id),
        api.listConsolidations(id).catch(() => [] as ConsolidationDto[]),
      ]);
      setPersons(ps);
      setRelations(rs);
      setConsolidations(cs);
      setLinkEvents(await api.listLinkEvents(id).catch(() => [] as LinkEventDto[]));
      if (!keepSelection) {
        setSelected(null);
        setPanel('detail');
      }
    } catch (e) {
      const msg = e instanceof ApiRequestError ? e.message : '加载失败';
      setErr(msg);
      setTreeError(msg);
      // 同一浏览器里换了账号（cookie 是全局的）时，旧页面仍指向旧账号的树，
      // 请求会 403，画面看起来像"数据全没了"。这里自动切回自己名下的树。
      try {
        const ts = await api.listTrees();
        setTrees(ts);
        if (!ts.some((t) => t.id === id)) {
          setPersons([]);
          setRelations([]);
          setConsolidations([]);
          setLinkEvents([]);
          setTreeId(ts[0]?.id ?? null);
        }
      } catch {
        // 连树列表都拿不到，多半是会话失效，上面的错误条已经说明问题
      }
    } finally {
      setLoadingTree(false);
    }
  }, []);

  useEffect(() => {
    if (treeId) void loadTree(treeId);
  }, [treeId, loadTree]);

  /** 刷新候选：跨账号场景下要看「与我所有树相关」的候选，不按单棵树过滤 */
  const refreshCandidates = useCallback(async () => {
    try {
      setCandidates(await api.listCandidates());
    } catch {
      setCandidates([]);
    }
  }, []);

  useEffect(() => {
    void refreshCandidates();
  }, [refreshCandidates]);

  const loadMatchStatus = useCallback(async () => {
    try {
      setMatchStatus(await api.matchingStatus());
    } catch {
      setMatchStatus(null);
    }
  }, []);

  useEffect(() => {
    if (email) void loadMatchStatus();
  }, [email, loadMatchStatus]);

  /** 寻找族人：按树全库比对，每棵树每天一次 */
  const searchKin = async (targetTreeId: string): Promise<void> => {
    setMatchMenuOpen(false);
    setSearching(true);
    setSearchNote(null);
    setErr(null);
    try {
      const r = await api.searchKin(targetTreeId);
      await Promise.all([refreshCandidates(), loadMatchStatus()]);
      setPanel('candidates');
      setSearchNote(
        r.newPairs > 0
          ? `新找到 ${r.newPairs} 条线索，共 ${r.candidateCount} 条候选`
          : r.candidateCount > 0
            ? `没有新增线索，当前共 ${r.candidateCount} 条候选`
            : '这次没有找到相符的族人，补充更多人物后明天再试',
      );
    } catch (e) {
      if (e instanceof ApiRequestError) {
        setSearchNote(e.message);
        await loadMatchStatus();
        setPanel('candidates');
      } else {
        setErr('寻找族人失败');
      }
    } finally {
      setSearching(false);
    }
  };

  const personById = useMemo(() => new Map(persons.map((p) => [p.id, p])), [persons]);

  const { roots, orphans } = useMemo(
    () =>
      buildTree(persons, relations, (id) => {
        const p = personById.get(id);
        // 融合复制进来的人标出来源族谱，否则两边同名同生日的记录无法区分
        if (!p?.fromOtherTree) return null;
        return { badge: p.originTreeTitle ?? '' };
      }),
    [persons, relations, personById],
  );

  /** person id → 本族节点（配偶属性节点不在其中） */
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

  /** 点击配偶节点 = 选中它属于的那个人 */
  const handleSelect = useCallback(
    (node: TreeNode | null): void => {
      if (!node) {
        setSelected(null);
        return;
      }
      setSelected(node.ownerId ? (nodeByPersonId.get(node.ownerId) ?? node) : node);
    },
    [nodeByPersonId],
  );

  const detail = selected ? persons.find((p) => p.id === selected.id) ?? null : null;

  /**
   * 支头：没有父辈的人。只有一支时它就是始祖，不算"断头"，集合留空；
   * 出现两支以上，说明有支被人为剪断（例如删了长辈），这些顶点才需要被看见。
   */
  const unparentedIds = useMemo(
    () => (roots.length > 1 ? new Set(roots.map((r) => r.id)) : new Set<string>()),
    [roots],
  );

  /** 父 → 子 索引，用于算"删这个人会带走多少人" */
  const childrenIndex = useMemo(() => {
    const m = new Map<string, string[]>();
    const push = (k: string, v: string): void => {
      const arr = m.get(k);
      if (arr) {
        if (!arr.includes(v)) arr.push(v);
      } else {
        m.set(k, [v]);
      }
    };
    for (const r of relations) {
      if (r.kind === 'parent') push(r.bId, r.aId);
      else if (r.kind === 'child') push(r.aId, r.bId);
    }
    return m;
  }, [relations]);

  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  const doDelete = async (): Promise<void> => {
    if (!detail) return;
    setDeleting(true);
    setDeleteErr(null);
    try {
      await api.deletePerson(detail.id);
      if (treeId) await loadTree(treeId);
      await loadMatchStatus();
      setSelected(null);
      setPanel('detail');
    } catch (e) {
      setDeleteErr(e instanceof ApiRequestError ? e.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const linkedCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of consolidations) m.set(c.personId, c.peers.length);
    return m;
  }, [consolidations]);

  const logout = async (): Promise<void> => {
    await api.logout().catch(() => undefined);
    location.reload();
  };

  const createTree = async (): Promise<void> => {
    if (newTreeTitle.trim() === '') return;
    setCreating(true);
    try {
      const t = await api.createTree(newTreeTitle.trim());
      const ts = await api.listTrees();
      setTrees(ts);
      setTreeId(t.id);
      setNewTreeTitle('');
      // 新树刚建、还没有人，刷新一下「寻找族人」的可找状态
      await loadMatchStatus();
    } catch (e) {
      setErr(e instanceof ApiRequestError ? e.message : '创建失败');
    } finally {
      setCreating(false);
    }
  };

  const refreshAll = async (): Promise<void> => {
    if (treeId) await loadTree(treeId, true);
    await refreshCandidates();
  };

  /** 编辑关系：换父/母就替换——删掉旧的那位，再写新的 */
  const replaceParent = async (
    personId: string,
    oldId: string | null,
    newId: string | null,
  ): Promise<void> => {
    if (!treeId) return;
    // 父母只保留一位：换人 = 先清掉此人现有的全部父辈，再写入新父辈
    const oldParentIds = relations
      .filter(
        (r) =>
          (r.kind === 'parent' && r.aId === personId) ||
          (r.kind === 'child' && r.bId === personId),
      )
      .map((r) => r.id);
    for (const rid of oldParentIds) await api.deleteRelation(rid);
    if (newId) await api.createRelation(treeId, { aId: personId, bId: newId, kind: 'parent' });
    await loadTree(treeId, true);
    await refreshCandidates();
  };

  const awaitingCount = candidates.filter((c) => c.awaitingMe).length;
  const canSearchAny = !!matchStatus?.trees.some((t) => t.canRun);
  const currentTreeStatus = matchStatus?.trees.find((t) => t.treeId === treeId) ?? null;

  if (booting) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-slate-400">
        加载中…
      </div>
    );
  }

  if (!email) {
    return <LoginPage notice={loginNotice} onLoggedIn={() => void boot()} />;
  }

  return (
    <div className="flex h-full flex-col bg-slate-50 text-slate-800">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-2.5">
        <div className="flex items-center gap-3">
          <h1 className="text-base font-semibold">FamilyTree 族谱</h1>
          {treeId && (
            <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
              {trees.find((t) => t.id === treeId)?.title ?? ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-500">
          <div className="relative">
            <button
              type="button"
              disabled={searching || !canSearchAny}
              onClick={() => setMatchMenuOpen((v) => !v)}
              title={
                trees.length === 0
                  ? '先建一棵族谱'
                  : canSearchAny
                    ? '选一棵族谱，和库里的其他族谱比一次（每棵树每天一次）'
                    : '今天所有族谱都找过了，明天再来'
              }
              className={`flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium ${
                searching || !canSearchAny
                  ? 'cursor-not-allowed bg-slate-100 text-slate-400'
                  : 'bg-blue-600 text-white hover:bg-blue-700'
              }`}
            >
              {searching ? (
                <>
                  <span className="inline-block h-2.5 w-2.5 animate-spin rounded-full border border-white border-t-transparent" />
                  正在比对…
                </>
              ) : (
                <>
                  寻找族人
                  <span className="text-[9px] opacity-80">▾</span>
                </>
              )}
            </button>

            {matchMenuOpen && (
              <>
                {/* 点空白处收起 */}
                <div
                  className="fixed inset-0 z-10"
                  onClick={() => setMatchMenuOpen(false)}
                />
                <div className="absolute right-0 z-20 mt-1 w-72 rounded-md border border-slate-200 bg-white py-1 shadow-lg">
                  <p className="px-2.5 py-1.5 text-[10px] text-slate-400">
                    选一棵族谱去和别人的比，每棵树每天一次
                  </p>
                  {matchStatus?.trees.length === 0 && (
                    <p className="px-2.5 py-2 text-[11px] text-slate-400">还没有族谱</p>
                  )}
                  {matchStatus?.trees.map((t) => (
                    <button
                      key={t.treeId}
                      type="button"
                      disabled={!t.canRun}
                      onClick={() => void searchKin(t.treeId)}
                      className={`flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs ${
                        t.canRun
                          ? 'text-slate-700 hover:bg-blue-50'
                          : 'cursor-not-allowed text-slate-300'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {t.title}
                        {t.treeId === treeId && (
                          <span className="ml-1 text-[10px] text-blue-500">当前</span>
                        )}
                      </span>
                      <span className="ml-2 shrink-0 text-[10px]">
                        {t.personCount === 0
                          ? '还没有人'
                          : t.canRun
                            ? t.rootName
                              ? `始祖 ${t.rootName}`
                              : '可找'
                            : '今日已找'}
                      </span>
                    </button>
                  ))}
                  {matchStatus && (
                    <p className="border-t border-slate-100 px-2.5 pt-1.5 pb-1 text-[10px] text-slate-400">
                      下一次机会：{new Date(matchStatus.nextAt).toLocaleString('zh-CN', { hour12: false })}
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setPanel('candidates');
              void refreshCandidates();
            }}
            className="relative rounded border border-slate-300 px-2 py-1 text-slate-600 hover:bg-slate-50"
          >
            匹配候选
            {candidates.length > 0 && (
              <span
                className={`absolute -right-1.5 -top-1.5 rounded-full px-1.5 text-[10px] text-white ${
                  awaitingCount > 0 ? 'bg-amber-500' : 'bg-red-500'
                }`}
              >
                {awaitingCount > 0 ? `${awaitingCount} 待办` : candidates.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setPanel('links');
            }}
            className="relative rounded border border-slate-300 px-2 py-1 text-slate-600 hover:bg-slate-50"
          >
            关联变动
            {linkEvents.length > 0 && (
              <span className="absolute -right-1.5 -top-1.5 rounded-full bg-sky-600 px-1.5 text-[10px] text-white">
                {linkEvents.length}
              </span>
            )}
          </button>
          <span>{email}</span>
          <button type="button" onClick={() => void logout()} className="text-slate-500 underline">
            退出
          </button>
        </div>
      </header>

      {err && (
        <div className="border-b border-red-200 bg-red-50 px-5 py-1.5 text-xs text-red-700">{err}</div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* 左：树列表 */}
        <aside className="flex w-56 shrink-0 flex-col border-r border-slate-200 bg-white">
          <div className="border-b border-slate-100 px-3 py-2 text-xs font-medium text-slate-500">
            我的族谱
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {trees.length === 0 && (
              <p className="px-1 py-3 text-[11px] text-slate-400">还没有族谱，先建一个</p>
            )}
            {trees.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTreeId(t.id)}
                className={`mb-1 w-full truncate rounded px-2 py-1.5 text-left text-sm ${
                  t.id === treeId
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                {t.title}
              </button>
            ))}
          </div>
          <div className="border-t border-slate-100 p-2">
            <input
              value={newTreeTitle}
              onChange={(e) => setNewTreeTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void createTree();
              }}
              placeholder="新建谱名"
              className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
            />
            <button
              type="button"
              disabled={creating || newTreeTitle.trim() === ''}
              onClick={() => void createTree()}
              className="mt-1.5 w-full rounded bg-slate-700 py-1 text-xs text-white disabled:opacity-40"
            >
              新建
            </button>
          </div>
        </aside>

        {/* 中：树视图 */}
        <main className="relative min-w-0 flex-1">
          {!treeId ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-400">
              请先创建或选择一个族谱
            </div>
          ) : loadingTree ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-400">
              正在加载这棵族谱…
            </div>
          ) : treeError ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
              <p className="text-sm text-red-600">这棵族谱没加载出来：{treeError}</p>
              <p className="text-xs text-slate-400">数据还在服务器上，只是这次请求没成功，重试即可。</p>
              <button
                type="button"
                onClick={() => void loadTree(treeId)}
                className="rounded bg-blue-600 px-4 py-1.5 text-sm text-white"
              >
                重新加载
              </button>
            </div>
          ) : persons.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3">
              <p className="text-sm text-slate-400">这个族谱还没有人物</p>
              <button
                type="button"
                onClick={() => setPanel('addPerson')}
                className="rounded bg-blue-600 px-4 py-1.5 text-sm text-white"
              >
                添加第一位祖先
              </button>
            </div>
          ) : (
            <TreeCanvas
              roots={roots}
              selectedId={selected?.id ?? null}
              onSelect={handleSelect}
              linkedCount={linkedCount}
              unparentedIds={unparentedIds}
            />
          )}

          <div className="absolute left-3 top-3 flex gap-2">
            {treeId && persons.length > 0 && (
              <button
                type="button"
                onClick={() => setPanel('addPerson')}
                className="rounded bg-blue-600 px-3 py-1.5 text-xs text-white shadow-sm"
              >
                + 人物
              </button>
            )}
          </div>

          <div className="absolute bottom-3 left-3 max-w-[70%] text-[11px] text-slate-400">
            滚轮缩放 · 拖拽平移 · 点击节点展开收起
            {orphans.length > 0 && ` ｜ ${orphans.length} 位人物尚未建立关系`}
            {roots.length > 1 && ` ｜ ${roots.length} 支没有父辈`}
          </div>
        </main>

        {/* 右：面板 */}
        <aside className="w-72 shrink-0 overflow-y-auto border-l border-slate-200 bg-white p-3">
          {panel === 'addPerson' && (
            <>
              <h2 className="mb-3 text-sm font-semibold">新增人物</h2>
              <PersonForm
                onSubmit={async (data: PersonInput) => {
                  if (!treeId) return;
                  await api.createPerson(treeId, data);
                  await loadTree(treeId);
                  await refreshCandidates();
                  await loadMatchStatus();
                  setPanel('detail');
                }}
                onCancel={() => setPanel('detail')}
              />
            </>
          )}

          {panel === 'editPerson' && detail && (
            <>
              <h2 className="mb-3 text-sm font-semibold">编辑人物</h2>
              <PersonForm
                initial={detail}
                onSubmit={async (data: PersonInput) => {
                  await api.updatePerson(detail.id, data);
                  await refreshAll();
                  setPanel('detail');
                }}
                onCancel={() => setPanel('detail')}
              />
            </>
          )}

          {panel === 'addRelation' && (
            <>
              <h2 className="mb-3 text-sm font-semibold">编辑关系</h2>
              <RelationForm
                persons={persons}
                relations={relations}
                presetA={selected?.id}
                onReplace={(personId, oldId, newId) => replaceParent(personId, oldId, newId)}
                onCancel={() => setPanel('detail')}
              />
            </>
          )}

          {panel === 'links' && treeId && (
            <LinkEventsPanel
              treeId={treeId}
              onChanged={() => void refreshAll()}
              onClose={() => setPanel('detail')}
            />
          )}

          {panel === 'candidates' && (
            <>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold">匹配候选</h2>
                <button
                  type="button"
                  onClick={() => setPanel('detail')}
                  className="text-xs text-slate-500"
                >
                  关闭
                </button>
              </div>
              {searchNote && (
                <p className="mb-3 rounded border border-blue-200 bg-blue-50 px-2.5 py-2 text-[11px] text-blue-800">
                  {searchNote}
                </p>
              )}
              {currentTreeStatus && !currentTreeStatus.canRun && (
                <p className="mb-3 text-[11px] text-slate-400">
                  这棵族谱今天已经找过一次，下次可用：
                  {new Date(matchStatus!.nextAt).toLocaleString('zh-CN', { hour12: false })}
                </p>
              )}
              <CandidatePanel candidates={candidates} onChanged={() => void refreshAll()} />
            </>
          )}

          {panel === 'deletePerson' && detail && (
            <>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold">删除「{detail.name}」</h2>
                <button
                  type="button"
                  onClick={() => setPanel('detail')}
                  className="text-xs text-slate-500"
                >
                  取消
                </button>
              </div>

              <p className="text-xs leading-relaxed text-slate-700">
                删除后会同时删掉他身上的父/母、子女关系，以及配偶属性。
              </p>
              <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-relaxed text-amber-800">
                {childrenIndex.get(detail.id)?.length
                  ? '他的子女会各自变成没有父辈的支头，本人和其他人物都不会跟着消失。'
                  : '他没有子女，删除只影响他本人。'}
                <br />
                这条操作由你负责，确认后再执行。
              </div>

              {deleteErr && <p className="mt-3 text-xs text-red-600">{deleteErr}</p>}

              <button
                type="button"
                disabled={deleting}
                onClick={() => void doDelete()}
                className="mt-4 w-full rounded-md bg-red-600 py-1.5 text-sm font-medium text-white disabled:opacity-50"
              >
                {deleting ? '删除中…' : '删除该人物及全部关系'}
              </button>
            </>
          )}

          {panel === 'detail' && (
            <>
              {!detail && (
                <p className="py-8 text-center text-xs text-slate-400">
                  点击树上的节点查看详情
                </p>
              )}
              {detail && (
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
                    {detail.address && <Row label="详细地址" value={detail.address} />}
                    {detail.phone && <Row label="联系电话" value={detail.phone} />}
                    {detail.email && <Row label="邮箱" value={detail.email} />}
                    {detail.bio && <Row label="个人简介" value={detail.bio} />}
                    {detail.note && <Row label="备注" value={detail.note} />}
                  </dl>

                  <div className="mt-4 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setPanel('editPerson')}
                      className="flex-1 rounded border border-slate-300 py-1.5 text-xs text-slate-700"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => setPanel('addRelation')}
                      className="flex-1 rounded border border-slate-300 py-1.5 text-xs text-slate-700"
                    >
                      编辑关系
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPanel('deletePerson')}
                    className="mt-2 w-full rounded border border-red-200 py-1.5 text-xs text-red-600"
                  >
                    删除该人物
                  </button>
                </>
              )}
            </>
          )}
        </aside>
      </div>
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

const FIELD_LABEL: Record<string, string> = {
  name: '姓名',
  birthYear: '出生年',
  birthMonth: '出生月',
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
  spouses: '姻亲（配偶）',
};

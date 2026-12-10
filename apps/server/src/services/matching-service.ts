import { DSU, blockingKeys, findCandidates, findCandidatesFor, projectVirtualTree } from '@familytree/core';
import type { Person, Relation, SameAsLink, VirtualTree } from '@familytree/core';
import { AppError, execute, query, queryOne, withTransaction } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';
import { toDomain } from '../repos/persons.js';
import type { PersonRow } from '../repos/persons.js';
import { listAll as listAllLinks } from '../repos/links.js';
import type { RelationRow } from '../repos/relations.js';
import { listAll as listAllRelations } from '../repos/relations.js';
import { assertCanRead } from '../repos/trees.js';
import { refreshTreeRoot } from './root-service.js';
import { forkPair } from './fork-service.js';
import { ensureTreeLink } from './tree-link-service.js';

function toDomainRelation(row: RelationRow): Relation {
  return { id: row.id, treeId: row.tree_id, aId: row.a_id, bId: row.b_id, kind: row.kind };
}

function toDomainLink(row: {
  id: string;
  tree_id: string;
  local_person_id: string;
  target_tree_id: string;
  target_person_id: string;
  confirmed_by: string;
  created_at: string;
}): SameAsLink {
  return {
    id: row.id,
    treeId: row.tree_id,
    localPersonId: row.local_person_id,
    targetTreeId: row.target_tree_id,
    targetPersonId: row.target_person_id,
    confirmedBy: row.confirmed_by,
    createdAt: row.created_at,
  };
}

/** 加载全量事实 */
export async function loadFacts(): Promise<{
  persons: Person[];
  relations: Relation[];
  links: SameAsLink[];
}> {
  const personRows = await query<PersonRow>('SELECT * FROM persons WHERE is_deleted = 0');
  const relationRows = await listAllRelations();
  const linkRows = await listAllLinks();

  // 姻亲（配偶）是人物属性，不建边、不生人物节点：只把姓名挂到人物上，
  // 供关系链印证比对。它们不会进入候选池，也不可能被选成始祖。
  const spouseRows = await query<{ personId: string; name: string }>(
    `SELECT ps.person_id AS personId, s.name AS name
       FROM person_spouses ps
       JOIN spouses s ON s.id = ps.spouse_id
      WHERE ps.is_deleted = 0 AND s.is_deleted = 0
      ORDER BY ps.person_id, ps.sort_order`,
  );
  const spouseNamesOf = new Map<string, string[]>();
  for (const r of spouseRows) {
    const list = spouseNamesOf.get(r.personId);
    if (list) list.push(r.name);
    else spouseNamesOf.set(r.personId, [r.name]);
  }

  return {
    persons: personRows.map((row) => ({
      ...toDomain(row),
      spouseNames: spouseNamesOf.get(row.id) ?? [],
    })),
    relations: relationRows.map(toDomainRelation),
    links: linkRows.map(toDomainLink),
  };
}

/**
 * 计算并落库匹配候选。
 *
 * 三种范围：
 * - scopeTreeId：只拿这一棵树的始祖去比库内其他人（"寻找族人"按树发起的默认路径，最省算力）
 * - sourcePersonId：只比对这一个人（旧增量路径，目前没在用）
 * - 都不传：全库两两比对（脚本/后台重建用）
 */
export async function computeCandidates(
  threshold = 60,
  sourcePersonId?: string | null,
  scopeTreeId?: string | null,
): Promise<{ candidateCount: number }> {
  const facts = await loadFacts();

  let results;
  if (scopeTreeId) {
    // 融合的单位是"树"，锚点是始祖：只需以本树始祖为基准去和别人比。
    // 反过来的方向（对方始祖 ↔ 我的枝）属于对方那棵树的配额，不在这里算。
    const rootId = await refreshTreeRoot(scopeTreeId);
    if (!rootId) return { candidateCount: 0 };
    const root = facts.persons.find((p) => p.id === rootId);
    if (!root) return { candidateCount: 0 };

    const keys = [...new Set(blockingKeys(root))];
    const placeholders = keys.map(() => '?').join(',');
    const blockRows = keys.length
      ? await query<{ person_id: string }>(
          `SELECT DISTINCT person_id FROM block_keys WHERE block_key IN (${placeholders})`,
          keys,
        )
      : [];
    const blockIds = new Set(blockRows.map((r) => r.person_id));

    const subFacts = {
      persons: facts.persons.filter((p) => blockIds.has(p.id) || p.id === rootId),
      relations: facts.relations,
    };
    results = findCandidatesFor(subFacts, rootId, threshold);
  } else if (sourcePersonId) {
    const target = facts.persons.find((p) => p.id === sourcePersonId);
    if (!target) return { candidateCount: 0 };

    // 倒排索引圈定同块候选，再交给 core 打分
    const keys = [...new Set(blockingKeys(target))];
    const placeholders = keys.map(() => '?').join(',');
    const blockRows = await query<{ person_id: string }>(
      `SELECT DISTINCT person_id FROM block_keys WHERE block_key IN (${placeholders})`,
      keys,
    );
    const blockIds = new Set(blockRows.map((r) => r.person_id));

    const subFacts = {
      persons: facts.persons.filter((p) => blockIds.has(p.id) || p.id === sourcePersonId),
      relations: facts.relations,
    };
    results = findCandidatesFor(subFacts, sourcePersonId, threshold);
  } else {
    results = findCandidates(
      { persons: facts.persons, relations: facts.relations },
      threshold,
    );
  }

  // 同一棵树内部两个人不算「跨树同一人」，不走确认链接流程
  const treeOf = new Map(facts.persons.map((p) => [p.id, p.treeId]));
  results = results.filter((c) => treeOf.get(c.personAId) !== treeOf.get(c.personBId));

  /**
   * 树级融合：融合的单位是「树」，锚点是始祖。
   * 只会产生「我的根 ↔ 你树里的某个节点」这种候选；
   * 枝与枝之间的同名不发起确认（产品约定）。
   */
  const treeRows = await query<{
    id: string;
    title: string;
    owner_id: string;
    root_person_id: string | null;
  }>('SELECT id, title, owner_id, root_person_id FROM trees');

  // 每次全量都重算始祖：新增父子关系可能让「根」换人
  for (const t of treeRows) {
    t.root_person_id = await refreshTreeRoot(t.id);
  }
  const rootOf = new Map<string, string>(); // personId -> treeId
  for (const t of treeRows) {
    if (t.root_person_id) rootOf.set(t.root_person_id, t.id);
  }

  // 只有至少一端是某棵树的始祖，才算树级融合候选
  results = results.filter((c) => rootOf.has(c.personAId) || rootOf.has(c.personBId));

  // 同一个账号下的树互相不融合：一个人维护的几棵树各管各的（成都本谱 vs 绵阳支谱）
  const ownerOfTree = new Map(treeRows.map((t) => [t.id, t.owner_id]));
  results = results.filter((c) => {
    const ta = treeOf.get(c.personAId);
    const tb = treeOf.get(c.personBId);
    if (!ta || !tb) return false;
    return ownerOfTree.get(ta) !== ownerOfTree.get(tb);
  });

  // 已在同一融合组里的两棵树不再互相发起
  const treeDsu = new DSU();
  for (const t of treeRows) treeDsu.add(t.id);
  for (const l of facts.links) {
    const ta = treeOf.get(l.localPersonId);
    const tb = treeOf.get(l.targetPersonId);
    if (ta && tb) treeDsu.union(ta, tb);
  }
  results = results.filter((c) => {
    const ta = treeOf.get(c.personAId);
    const tb = treeOf.get(c.personBId);
    if (!ta || !tb) return false;
    return treeDsu.find(ta) !== treeDsu.find(tb);
  });

  // 一对树只留分数最高的一条，避免同一个始祖对对方多个节点重复刷候选
  const bestPerPair = new Map<string, (typeof results)[number]>();
  for (const c of results) {
    const ta = treeOf.get(c.personAId) ?? '';
    const tb = treeOf.get(c.personBId) ?? '';
    const key = [ta, tb].sort().join('|');
    const cur = bestPerPair.get(key);
    if (!cur || c.score > cur.score) bestPerPair.set(key, c);
  }
  results = [...bestPerPair.values()];

  // 候选是派生数据：旧的人级（scope='person'）候选取代后一律清掉，
  // 连同它们的确认记录与私信，避免旧模型残留混进待办列表
  await execute(
    `DELETE m FROM messages m JOIN candidates c ON c.id = m.candidate_id WHERE c.scope <> 'root'`,
  );
  await execute(
    `DELETE cc FROM candidate_consents cc JOIN candidates c ON c.id = cc.candidate_id WHERE c.scope <> 'root'`,
  );
  await execute(`DELETE FROM candidates WHERE scope <> 'root'`);

  const keepPairs = new Set(
    results.map((c) => {
      const [a, b] =
        c.personAId < c.personBId ? [c.personAId, c.personBId] : [c.personBId, c.personAId];
      return `${a}|${b}`;
    }),
  );

  if (results.length > 0) {
    const now = utcNow();
    const ownerOf = new Map(treeRows.map((t) => [t.id, t.owner_id]));
    const nameOf = new Map(facts.persons.map((p) => [p.id, p.name]));

    await withTransaction(async (conn) => {
      for (const c of results) {
        // 规范化方向：一对人物只存一条，否则 A-B 与 B-A 会各存一行，
        // 还会因为两次计算时机不同而出现两条分数不一致的重复候选
        const [aId, bId] =
          c.personAId < c.personBId
            ? [c.personAId, c.personBId]
            : [c.personBId, c.personAId];

        // 先判断是否已存在：老版本 MySQL 服务端对 ON DUPLICATE KEY UPDATE
        // 的 affectedRows 返回值不可靠，不能用来判断「是否新候选」
        const prior = (await conn.query(
          'SELECT id, chain_verified FROM candidates WHERE person_a_id = ? AND person_b_id = ? LIMIT 1',
          [aId, bId],
        )) as unknown as [{ id: string; chain_verified: number }[], unknown];
        const existing = prior[0][0];
        const isNew = !existing;

        // 该配对若已建立链接，候选直接落成 confirmed，避免重建后又冒出来当待办
        const linked = (await conn.query(
          `SELECT id FROM same_as_links
            WHERE (local_person_id = ? AND target_person_id = ?)
               OR (local_person_id = ? AND target_person_id = ?) LIMIT 1`,
          [aId, bId, bId, aId],
        )) as unknown as [{ id: string }[], unknown];
        const initialStatus = linked[0].length > 0 ? 'confirmed' : 'open';

        // 一对树只留一条待办：按树发起的扫描可能算出与已有候选不同的锚点，
        // 若这棵树和对方树已经有一条 open 候选，就不再新增第二条
        const treeA = treeOf.get(c.personAId) ?? '';
        const treeB = treeOf.get(c.personBId) ?? '';
        const dup = (await conn.query(
          `SELECT c.id FROM candidates c
             JOIN persons pa ON pa.id = c.person_a_id
             JOIN persons pb ON pb.id = c.person_b_id
            WHERE c.status = 'open'
              AND ((pa.tree_id = ? AND pb.tree_id = ?) OR (pa.tree_id = ? AND pb.tree_id = ?))
            LIMIT 1`,
          [treeA, treeB, treeB, treeA],
        )) as unknown as [{ id: string }[], unknown];
        if (dup[0].length > 0) continue;

        const freshId = newId();
        await conn.query(
          `INSERT INTO candidates
             (id, person_a_id, person_b_id, score, reasons, status, chain_verified, scope, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'root', ?)
           ON DUPLICATE KEY UPDATE
             score = VALUES(score),
             reasons = VALUES(reasons),
             chain_verified = VALUES(chain_verified),
             scope = 'root'`,
          [
            freshId,
            aId,
            bId,
            c.score,
            JSON.stringify(c.reasons),
            initialStatus,
            c.chainVerified ? 1 : 0,
            now,
          ],
        );

        // 命中已有行时真实 id 是库里那条，新生成的 freshId 并未落库
        const candidateId = isNew ? freshId : existing.id;

        // 系统主动发起：候选新建立、或从「只看姓名」升级为「关系链印证」时，
        // 留一条开场消息给双方。升级场景必须补发，否则候选先落库、
        // 关系后录入时这条印证永远静默。
        const ownerA = ownerOf.get(treeOf.get(c.personAId) ?? '') ?? null;
        const ownerB = ownerOf.get(treeOf.get(c.personBId) ?? '') ?? null;
        const isCrossAccount = !!ownerA && !!ownerB && ownerA !== ownerB;
        const becameVerified =
          !isNew && Number(existing.chain_verified) !== 1 && c.chainVerified;

        if ((isNew || becameVerified) && c.chainVerified && isCrossAccount) {
          const already = (await conn.query(
            `SELECT id FROM messages WHERE candidate_id = ? AND sender_id = 'system' LIMIT 1`,
            [candidateId],
          )) as unknown as [{ id: string }[], unknown];

          if (already[0].length === 0) {
            const relText = c.reasons
              .filter((r) => r.startsWith('两边'))
              .map((r) => r.replace(/\s*\(\+\d+\)$/, ''))
              .join('、');
            await conn.query(
              `INSERT INTO messages (id, candidate_id, sender_id, body, created_at, read_at)
               VALUES (?, ?, 'system', ?, ?, NULL)`,
              [
                newId(),
                candidateId,
                `系统比对发现两棵树的始祖位置可能重合：「${nameOf.get(c.personAId) ?? ''}」与「${nameOf.get(c.personBId) ?? ''}」` +
                  (relText ? `，并且${relText}` : '') +
                  '。确认后两棵树会融合成一棵大树，组内所有人都能看到完整的一棵。请双方核对后再确认。',
                now,
              ],
            );
          }
        }
      }

      // 结构变化后不再成立的树级候选（比如始祖已与对方融合）直接清掉。
      // 按树发起的扫描只覆盖「本树 vs 别人」，清理范围也必须收在本树，
      // 否则每按一次别人的树，就会把全库其它树的候选一并删掉。
      const existingRoot = (await conn.query(
        scopeTreeId
          ? `SELECT c.id, c.person_a_id, c.person_b_id FROM candidates c
               JOIN persons pa ON pa.id = c.person_a_id
               JOIN persons pb ON pb.id = c.person_b_id
              WHERE c.scope = 'root' AND (pa.tree_id = ? OR pb.tree_id = ?)`
          : `SELECT id, person_a_id, person_b_id FROM candidates WHERE scope = 'root'`,
        scopeTreeId ? [scopeTreeId, scopeTreeId] : [],
      )) as unknown as [
        { id: string; person_a_id: string; person_b_id: string }[],
        unknown,
      ];
      for (const row of existingRoot[0]) {
        if (!keepPairs.has(`${row.person_a_id}|${row.person_b_id}`)) {
          await conn.query('DELETE FROM messages WHERE candidate_id = ?', [row.id]);
          await conn.query('DELETE FROM candidate_consents WHERE candidate_id = ?', [row.id]);
          await conn.query('DELETE FROM candidates WHERE id = ?', [row.id]);
        }
      }
    });
  }

  return { candidateCount: results.length };
}

export interface VirtualPersonDetail {
  componentId: string;
  members: string[];
  displayName: string;
  birthYear: number | null;
  birthMonth: number | null;
  nativePlace: string | null;
  gender: string;
  treeCount: number;
  conflicts: Array<{ field: string; values: Array<{ value: unknown; personId: string }> }>;
  /** 每个成员来自哪棵树、当时怎么填的 */
  memberDetails: Array<{
    id: string;
    name: string;
    birthYear: number;
    nativePlace: string;
    treeId: string;
    treeTitle: string;
  }>;
}

export interface VirtualTreeDetail {
  persons: VirtualPersonDetail[];
  relations: Array<{ aComponentId: string; bComponentId: string; kind: string }>;
}

/**
 * 虚拟树投影（实时计算，不落库）。
 *
 * 融合已经落进各自的本地树，这里只按「我名下树的成员」做同人聚合，
 * 用于展示我这一侧合并后的分量，不再跨融合组扩展。
 */
export async function computeVirtualTree(userId?: string): Promise<VirtualTreeDetail> {
  const facts = await loadFacts();
  const tree = projectVirtualTree(facts.persons, facts.relations, facts.links);

  const personById = new Map(facts.persons.map((p) => [p.id, p]));
  const treeRows = await query<{ id: string; title: string }>('SELECT id, title FROM trees');
  const titleOf = new Map(treeRows.map((t) => [t.id, t.title]));

  let visible = tree.persons;
  if (userId) {
    const myTrees = await query<{ id: string }>('SELECT id FROM trees WHERE owner_id = ?', [
      userId,
    ]);
    const myTreeIds = new Set(myTrees.map((t) => t.id));
    visible = visible.filter((v) =>
      v.members.some((id) => myTreeIds.has(personById.get(id)?.treeId ?? '')),
    );
  }

  const visibleComps = new Set(visible.map((v) => v.componentId));

  return {
    persons: visible.map((v) => ({
      componentId: v.componentId,
      members: v.members,
      displayName: v.displayName,
      birthYear: v.birthYear,
      birthMonth: v.birthMonth,
      nativePlace: v.nativePlace,
      gender: v.gender,
      treeCount: v.treeCount,
      conflicts: v.conflicts,
      memberDetails: v.members.map((id) => {
        const p = personById.get(id);
        return {
          id,
          name: p?.name ?? '',
          birthYear: p?.birthYear ?? 0,
          nativePlace: p?.nativePlace ?? '',
          treeId: p?.treeId ?? '',
          treeTitle: titleOf.get(p?.treeId ?? '') ?? '',
        };
      }),
    })),
    relations: tree.relations.filter(
      (r) => visibleComps.has(r.aComponentId) && visibleComps.has(r.bComponentId),
    ),
  };
}

/**
 * 重建分量物化表。
 * confirm / revoke 之后调用；实体架构上分量是派生数据，可随时重建。
 */
export async function rebuildComponents(): Promise<number> {
  const facts = await loadFacts();
  const dsu = new DSU();
  for (const p of facts.persons) dsu.add(p.id);
  for (const link of facts.links) {
    dsu.add(link.localPersonId);
    dsu.add(link.targetPersonId);
    dsu.union(link.localPersonId, link.targetPersonId);
  }

  const now = utcNow();
  await withTransaction(async (conn) => {
    await conn.query('DELETE FROM components');
    for (const p of facts.persons) {
      await conn.query(
        'INSERT INTO components (person_id, component_id, version, updated_at) VALUES (?, ?, 1, ?)',
        [p.id, dsu.find(p.id), now],
      );
    }
  });

  return facts.persons.length;
}

export interface CandidateView {
  id: string;
  score: number;
  reasons: string[];
  status: string;
  /** 当前用户是否参与了这条候选 */
  isMine: boolean;
  /** 我参与的树（我不参与时为 null） */
  myTreeId: string | null;
  /** 我已确认 */
  iConfirmed: boolean;
  /** 对方已确认 */
  peerConfirmed: boolean;
  /** 双方不是同一个 owner，且对方已确认、我还没确认 */
  awaitingMe: boolean;
  /** 关系链印证：两边至少一条亲属关系同名对应，由系统主动发起 */
  chainVerified: boolean;
  /** 候选作用域：root = 树级融合（始祖对齐），person = 旧的人级比对 */
  scope: string;
  a: {
    id: string;
    name: string;
    birthYear: number;
    nativePlace: string;
    treeId: string;
    treeTitle: string;
    isMine: boolean;
  };
  b: {
    id: string;
    name: string;
    birthYear: number;
    nativePlace: string;
    treeId: string;
    treeTitle: string;
    isMine: boolean;
  };
}

/**
 * 查询候选列表。
 *
 * 安全边界：只返回当前用户参与的候选。
 * 传 treeId 时还会校验该树可读，避免用别人的 treeId 偷窥候选。
 */
export async function listCandidates(
  userId: string,
  treeId?: string,
  limit = 50,
): Promise<CandidateView[]> {
  if (treeId) await assertCanRead(treeId, userId);

  const params: unknown[] = [];
  // 已建立 same_as 链接的配对不再作为待办出现（状态可能与重建后的候选不同步）
  let where = `c.status IN ('open', 'pending')
    AND NOT EXISTS (
      SELECT 1 FROM same_as_links l
       WHERE (l.local_person_id = c.person_a_id AND l.target_person_id = c.person_b_id)
          OR (l.local_person_id = c.person_b_id AND l.target_person_id = c.person_a_id)
    )`;

  if (treeId) {
    where += ' AND (pa.tree_id = ? OR pb.tree_id = ?)';
    params.push(treeId, treeId);
  } else {
    where += ' AND (ta.owner_id = ? OR tb.owner_id = ?)';
    params.push(userId, userId);
  }

  // 我忽略过的配对不再推给我；对方那边仍然保留
  where += ` AND NOT EXISTS (
      SELECT 1 FROM candidate_consents cc
       WHERE cc.candidate_id = c.id AND cc.user_id = ? AND cc.decision = 'reject'
    )`;
  params.push(userId);

  const rows = await query<{
    id: string;
    score: number;
    reasons: string | null;
    status: string;
    chain_verified: number;
    scope: string;
    a_id: string;
    a_name: string;
    a_year: number;
    a_city: string;
    a_tree: string;
    a_tree_title: string | null;
    a_owner: string;
    b_id: string;
    b_name: string;
    b_year: number;
    b_city: string;
    b_tree: string;
    b_tree_title: string | null;
    b_owner: string;
  }>(
    `SELECT c.id, c.score, c.reasons, c.status, c.chain_verified, c.scope,
            pa.id AS a_id, pa.name AS a_name, pa.birth_year AS a_year, pa.native_place AS a_city,
            pa.tree_id AS a_tree, ta.title AS a_tree_title, ta.owner_id AS a_owner,
            pb.id AS b_id, pb.name AS b_name, pb.birth_year AS b_year, pb.native_place AS b_city,
            pb.tree_id AS b_tree, tb.title AS b_tree_title, tb.owner_id AS b_owner
     FROM candidates c
     JOIN persons pa ON pa.id = c.person_a_id
     JOIN persons pb ON pb.id = c.person_b_id
     JOIN trees ta ON ta.id = pa.tree_id
     JOIN trees tb ON tb.id = pb.tree_id
     WHERE ${where}
       AND ta.owner_id <> tb.owner_id
     ORDER BY c.score DESC
     LIMIT ?`,
    [...params, limit],
  );

  if (rows.length === 0) return [];

  // 一次取出所有相关确认记录
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const consents = await query<{ candidate_id: string; user_id: string; decision: string }>(
    `SELECT candidate_id, user_id, decision FROM candidate_consents WHERE candidate_id IN (${ph})`,
    ids,
  );
  const byCandidate = new Map<string, Map<string, string>>();
  for (const c of consents) {
    const m = byCandidate.get(c.candidate_id) ?? new Map<string, string>();
    m.set(c.user_id, c.decision);
    byCandidate.set(c.candidate_id, m);
  }

  return rows.map((r) => {
    const iAmA = r.a_owner === userId;
    const iAmB = r.b_owner === userId;
    const decisionMap = byCandidate.get(r.id) ?? new Map<string, string>();

    const myDecision = decisionMap.get(userId);
    const peerOwner = iAmA ? r.b_owner : r.a_owner;
    const peerDecision = decisionMap.get(peerOwner);

    const iConfirmed = myDecision === 'confirm';
    const peerConfirmed = peerDecision === 'confirm';

    return {
      id: r.id,
      score: r.score,
      reasons: safeParseArray(r.reasons),
      status: r.status,
      isMine: iAmA || iAmB,
      myTreeId: iAmA ? r.a_tree : iAmB ? r.b_tree : null,
      iConfirmed,
      peerConfirmed,
      awaitingMe: peerConfirmed && !iConfirmed,
      chainVerified: Number(r.chain_verified) === 1,
      scope: r.scope,
      a: {
        id: r.a_id,
        name: r.a_name,
        birthYear: r.a_year,
        nativePlace: r.a_city,
        treeId: r.a_tree,
        treeTitle: r.a_tree_title ?? '',
        isMine: iAmA,
      },
      b: {
        id: r.b_id,
        name: r.b_name,
        birthYear: r.b_year,
        nativePlace: r.b_city,
        treeId: r.b_tree,
        treeTitle: r.b_tree_title ?? '',
        isMine: iAmB,
      },
    };
  });
}

function safeParseArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

interface CandidateRowForDecision {
  id: string;
  person_a_id: string;
  person_b_id: string;
  status: string;
  a_tree: string;
  b_tree: string;
  a_owner: string;
  b_owner: string;
  a_name: string;
  b_name: string;
}

async function loadCandidateForDecision(candidateId: string): Promise<CandidateRowForDecision> {
  const row = await queryOne<CandidateRowForDecision>(
    `SELECT c.id, c.person_a_id, c.person_b_id, c.status,
            pa.tree_id AS a_tree, pb.tree_id AS b_tree,
            ta.owner_id AS a_owner, tb.owner_id AS b_owner,
            pa.name AS a_name, pb.name AS b_name
     FROM candidates c
     JOIN persons pa ON pa.id = c.person_a_id
     JOIN persons pb ON pb.id = c.person_b_id
     JOIN trees ta ON ta.id = pa.tree_id
     JOIN trees tb ON tb.id = pb.tree_id
     WHERE c.id = ?`,
    [candidateId],
  );
  if (!row) throw new AppError('NOT_FOUND', '候选不存在', 404);
  return row;
}

/**
 * 建立 same-as 链接（幂等）。
 * 用 status 的条件更新保证并发下只写一条链接。
 */
async function createLinkFromCandidate(
  row: CandidateRowForDecision,
  userId: string,
): Promise<{ linkId: string | null; created: boolean }> {
  const linkId = newId();
  const now = utcNow();

  const created = await withTransaction(async (conn) => {
    const [upd] = (await conn.query(
      "UPDATE candidates SET status = 'confirmed' WHERE id = ? AND status IN ('open', 'pending')",
      [row.id],
    )) as unknown as [{ affectedRows?: number }, unknown];

    if ((upd.affectedRows ?? 0) === 0) return false;

    await conn.query(
      `INSERT INTO same_as_links
        (id, tree_id, local_person_id, target_tree_id, target_person_id, snapshot, confirmed_by, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
      [linkId, row.a_tree, row.person_a_id, row.b_tree, row.person_b_id, userId, now],
    );
    return true;
  });

  // 融合一旦成立就落地：把对方整棵树复制进自己这棵树，双方各自持有一棵完整大树。
  // 之后各改各的，不再有独立的「共识树」投影。
  if (created) {
    await rebuildComponents();
    await forkPair({
      treeA: row.a_tree,
      personA: row.person_a_id,
      treeB: row.b_tree,
      personB: row.person_b_id,
    });
    // 融合之后保持长效关联：之后一侧的增删改会流到另一侧
    await ensureTreeLink(row.a_tree, row.b_tree);
    await rebuildComponents();
  }
  return { linkId: created ? linkId : null, created };
}

export interface ConfirmResult {
  linkId: string | null;
  /** true 表示已建立链接；false 表示还在等对方确认 */
  linked: boolean;
  /** 是否在等对方确认 */
  pending: boolean;
}

/**
 * 确认候选。
 *
 * 只有跨账号的树才谈得上融合：双方各自确认，都同意了才建立链接。
 * 同一个账号下的两棵树不融合，各自维护。
 */
export async function confirmCandidate(
  candidateId: string,
  userId: string,
): Promise<ConfirmResult> {
  const row = await loadCandidateForDecision(candidateId);

  if (row.a_owner !== userId && row.b_owner !== userId) {
    throw new AppError('FORBIDDEN', '你与这条候选无关，无权确认', 403);
  }
  if (row.a_owner === row.b_owner) {
    throw new AppError(
      'SAME_OWNER',
      '同一个账号下的族谱不参与融合，请各自维护',
      409,
    );
  }
  if (row.status === 'dismissed') {
    throw new AppError('CANDIDATE_CLOSED', '该候选已被拒绝，无法再确认', 409);
  }
  if (row.status === 'confirmed') {
    return { linkId: null, linked: true, pending: false };
  }

  const peerOwner = row.a_owner === userId ? row.b_owner : row.a_owner;

  await execute(
    `INSERT INTO candidate_consents (candidate_id, user_id, decision, created_at)
     VALUES (?, ?, 'confirm', ?)
     ON DUPLICATE KEY UPDATE decision = 'confirm', created_at = VALUES(created_at)`,
    [candidateId, userId, utcNow()],
  );

  // 对方可能忽略过。我方既然确认了，这条候选要重新回到对方视野等他表态，
  // 否则「我先点了忽略」会把一件双方都可能想做的事单方面掐死
  await execute(
    "DELETE FROM candidate_consents WHERE candidate_id = ? AND user_id = ? AND decision = 'reject'",
    [candidateId, peerOwner],
  );

  // 跨账号：看对方是否已经确认
  const peer = await queryOne<{ decision: string }>(
    'SELECT decision FROM candidate_consents WHERE candidate_id = ? AND user_id = ?',
    [candidateId, peerOwner],
  );

  if (peer?.decision === 'confirm') {
    await execute(
      "UPDATE candidates SET status = 'pending' WHERE id = ? AND status = 'open'",
      [candidateId],
    );
    const r = await createLinkFromCandidate(row, userId);
    return { linkId: r.linkId, linked: r.created, pending: false };
  }

  await execute(
    "UPDATE candidates SET status = 'pending' WHERE id = ? AND status = 'open'",
    [candidateId],
  );
  return { linkId: null, linked: false, pending: true };
}

/**
 * 忽略候选。
 *
 * 只代表"我这边不想再看到"：候选仍留在对方列表里，对方照样可以确认。
 * 只有双方都忽略过，这条配对才彻底作废（`status = dismissed`），
 * 否则下次扫描会再冒出来。
 */
export async function dismissCandidate(candidateId: string, userId: string): Promise<void> {
  const row = await loadCandidateForDecision(candidateId);
  if (row.a_owner !== userId && row.b_owner !== userId) {
    throw new AppError('FORBIDDEN', '你与这条候选无关，无权处理', 403);
  }
  if (row.status === 'confirmed') {
    throw new AppError('CANDIDATE_CLOSED', '已确认的候选不能直接拒绝，请先撤销链接', 409);
  }

  const peerOwner = row.a_owner === userId ? row.b_owner : row.a_owner;

  await withTransaction(async (conn) => {
    await conn.query(
      `INSERT INTO candidate_consents (candidate_id, user_id, decision, created_at)
       VALUES (?, ?, 'reject', ?)
       ON DUPLICATE KEY UPDATE decision = 'reject', created_at = VALUES(created_at)`,
      [candidateId, userId, utcNow()],
    );

    const peer = (await conn.query(
      'SELECT decision FROM candidate_consents WHERE candidate_id = ? AND user_id = ?',
      [candidateId, peerOwner],
    )) as unknown as [{ decision: string }[], unknown];

    const bothRejected = peer[0]?.[0]?.decision === 'reject';
    await conn.query('UPDATE candidates SET status = ? WHERE id = ?', [
      bothRejected ? 'dismissed' : 'open',
      candidateId,
    ]);
  });
}

/** 撤销链接并重建分量（只能撤销与本方树相关的链接） */
export async function revokeLink(linkId: string, userId: string): Promise<void> {
  const row = await queryOne<{
    id: string;
    a_owner: string;
    b_owner: string;
    local_person_id: string;
    target_person_id: string;
  }>(
    `SELECT l.id, ta.owner_id AS a_owner, tb.owner_id AS b_owner,
            l.local_person_id, l.target_person_id
     FROM same_as_links l
     JOIN persons lp ON lp.id = l.local_person_id
     JOIN persons tp ON tp.id = l.target_person_id
     JOIN trees ta ON ta.id = lp.tree_id
     JOIN trees tb ON tb.id = tp.tree_id
     WHERE l.id = ?`,
    [linkId],
  );
  if (!row) throw new AppError('NOT_FOUND', '链接不存在', 404);
  if (row.a_owner !== userId && row.b_owner !== userId) {
    throw new AppError('FORBIDDEN', '你与这条链接无关，无权撤销', 403);
  }
  await execute('DELETE FROM same_as_links WHERE id = ?', [linkId]);
  await rebuildComponents();
}

/** 列出某人物参与的所有链接 */
export async function listLinksOfPerson(personId: string) {
  return query<{ id: string; local_person_id: string; target_person_id: string }>(
    'SELECT id, local_person_id, target_person_id FROM same_as_links WHERE local_person_id = ? OR target_person_id = ?',
    [personId, personId],
  );
}

export interface ConsolidationPeer {
  linkId: string;
  personId: string;
  name: string;
  birthYear: number;
  nativePlace: string;
  treeTitle: string;
}

export interface ConsolidationView {
  personId: string;
  personName: string;
  componentSize: number;
  peers: ConsolidationPeer[];
}

/**
 * 某棵树的「跨树合体」情况：每个被确认过 same-as 的人，
 * 列出对方是谁、在哪棵树，以及所在分量（共识人物）一共包含几个本地点。
 */
export async function listConsolidations(
  treeId: string,
  userId: string,
): Promise<ConsolidationView[]> {
  await assertCanRead(treeId, userId);

  const rows = await query<{
    link_id: string;
    local_id: string;
    local_name: string;
    local_year: number;
    local_city: string;
    local_tree: string;
    target_id: string;
    target_name: string;
    target_year: number;
    target_city: string;
    target_tree: string;
    local_tree_title: string | null;
    target_tree_title: string | null;
  }>(
    `SELECT l.id AS link_id,
            lp.id AS local_id, lp.name AS local_name, lp.birth_year AS local_year,
            lp.native_place AS local_city, lp.tree_id AS local_tree,
            tp.id AS target_id, tp.name AS target_name, tp.birth_year AS target_year,
            tp.native_place AS target_city, tp.tree_id AS target_tree,
            lt.title AS local_tree_title, tt.title AS target_tree_title
     FROM same_as_links l
     JOIN persons lp ON lp.id = l.local_person_id
     JOIN persons tp ON tp.id = l.target_person_id
     LEFT JOIN trees lt ON lt.id = lp.tree_id
     LEFT JOIN trees tt ON tt.id = tp.tree_id
     WHERE lp.tree_id = ? OR tp.tree_id = ?
     ORDER BY l.created_at`,
    [treeId, treeId],
  );

  if (rows.length === 0) return [];

  const mine = new Set<string>();
  const peerOf = new Map<string, ConsolidationPeer[]>();
  const nameOf = new Map<string, string>();

  for (const r of rows) {
    const localIsMine = r.local_tree === treeId;
    const myId = localIsMine ? r.local_id : r.target_id;
    const myName = localIsMine ? r.local_name : r.target_name;
    const peer = localIsMine
      ? {
          linkId: r.link_id,
          personId: r.target_id,
          name: r.target_name,
          birthYear: r.target_year,
          nativePlace: r.target_city,
          treeTitle: r.target_tree_title ?? '',
        }
      : {
          linkId: r.link_id,
          personId: r.local_id,
          name: r.local_name,
          birthYear: r.local_year,
          nativePlace: r.local_city,
          treeTitle: r.local_tree_title ?? '',
        };

    mine.add(myId);
    nameOf.set(myId, myName);
    const arr = peerOf.get(myId);
    if (arr) arr.push(peer);
    else peerOf.set(myId, [peer]);
  }

  // 分量规模：同一分量下的本地点数量
  const ids = [...mine];
  const ph = ids.map(() => '?').join(',');
  const compRows = await query<{ person_id: string; component_id: string }>(
    `SELECT person_id, component_id FROM components WHERE person_id IN (${ph})`,
    ids,
  );
  const compOf = new Map(compRows.map((r) => [r.person_id, r.component_id]));
  const compIds = [...new Set(compRows.map((r) => r.component_id))];

  const sizeOf = new Map<string, number>();
  if (compIds.length > 0) {
    const ph2 = compIds.map(() => '?').join(',');
    const sizes = await query<{ component_id: string; n: number }>(
      `SELECT component_id, COUNT(*) AS n FROM components WHERE component_id IN (${ph2}) GROUP BY component_id`,
      compIds,
    );
    for (const s of sizes) sizeOf.set(s.component_id, Number(s.n));
  }

  return ids.map((id) => ({
    personId: id,
    personName: nameOf.get(id) ?? '',
    componentSize: sizeOf.get(compOf.get(id) ?? '') ?? 0,
    peers: peerOf.get(id) ?? [],
  }));
}

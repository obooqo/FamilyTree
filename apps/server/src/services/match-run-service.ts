import { AppError, execute, query, queryOne } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';
import { computeCandidates } from './matching-service.js';
import { assertCanRead } from '../repos/trees.js';

/**
 * "寻找族人"：手动触发的匹配，**按树**计算配额，每棵树每天一次。
 *
 * 之前是增删改人物就自动跑全库匹配：
 * 1. 改个错别字也在扫全库；
 * 2. 候选在用户不知情时冒出来，像个后台任务。
 * 现在改成显式动作，而且只比"这一棵树的始祖"与库内其他人，
 * 不再每次扫全表。
 */

/**
 * 每天一次的配额开关：**默认关闭**（测试阶段可以反复"寻找族人"）。
 * 要恢复"每棵树每天一次"，启动时设 `MATCH_DAILY_LIMIT=on`。
 * 关闭时 match_runs 只留当天一条、时间戳刷新。
 */
export function dailyLimitEnabled(): boolean {
  const v = (process.env.MATCH_DAILY_LIMIT ?? 'off').trim().toLowerCase();
  return ['on', '1', 'true', 'yes'].includes(v);
}

/** 按 UTC+8 取当天日期键，与用户直觉的"今天"对齐 */
export function dayKeyOf(when = new Date()): string {
  const t = new Date(when.getTime() + 8 * 3600_000);
  const y = t.getUTCFullYear();
  const m = String(t.getUTCMonth() + 1).padStart(2, '0');
  const d = String(t.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

/** 下一次可用的时刻：明天 00:00（UTC+8） */
function nextResetAt(): string {
  const now = new Date();
  const cn = new Date(now.getTime() + 8 * 3600_000);
  const next = Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate() + 1);
  return new Date(next - 8 * 3600_000).toISOString();
}

export interface TreeMatchStatus {
  treeId: string;
  title: string;
  canRun: boolean;
  lastRunAt: string | null;
  lastCount: number;
  /** 树上还没有人时不能找 */
  personCount: number;
  rootName: string | null;
}

export interface MatchStatus {
  /** 每棵树各有一份配额 */
  trees: TreeMatchStatus[];
  nextAt: string;
}

/** 列出我名下每棵树今天还能不能找 */
export async function matchStatus(userId: string): Promise<MatchStatus> {
  const trees = await query<{
    id: string;
    title: string;
    root_person_id: string | null;
    person_count: number;
  }>(
    `SELECT t.id, t.title, t.root_person_id,
            (SELECT COUNT(*) FROM persons p WHERE p.tree_id = t.id AND p.is_deleted = 0) AS person_count
       FROM trees t
      WHERE t.owner_id = ?
      ORDER BY t.created_at`,
    [userId],
  );

  const today = await query<{ tree_id: string }>(
    'SELECT tree_id FROM match_runs WHERE user_id = ? AND day_key = ?',
    [userId, dayKeyOf()],
  );
  const ranToday = new Set(today.map((r) => r.tree_id));

  const lastRows = await query<{
    tree_id: string;
    ran_at: string;
    candidate_count: number;
  }>(
    `SELECT tree_id, ran_at, candidate_count FROM match_runs
      WHERE user_id = ? ORDER BY ran_at DESC`,
    [userId],
  );
  const lastOf = new Map<string, { ran_at: string; count: number }>();
  for (const r of lastRows) {
    if (!lastOf.has(r.tree_id)) lastOf.set(r.tree_id, { ran_at: r.ran_at, count: r.candidate_count });
  }

  const rootIds = trees.map((t) => t.root_person_id).filter((v): v is string => !!v);
  const rootNames = new Map<string, string>();
  if (rootIds.length > 0) {
    const rows = await query<{ id: string; name: string }>(
      `SELECT id, name FROM persons WHERE id IN (${rootIds.map(() => '?').join(',')})`,
      rootIds,
    );
    for (const r of rows) rootNames.set(r.id, r.name);
  }

  return {
    nextAt: nextResetAt(),
    trees: trees.map((t) => {
      const last = lastOf.get(t.id);
      return {
        treeId: t.id,
        title: t.title,
        canRun: (!dailyLimitEnabled() || !ranToday.has(t.id)) && Number(t.person_count) > 0,
        lastRunAt: last?.ran_at ?? null,
        lastCount: last?.count ?? 0,
        personCount: Number(t.person_count),
        rootName: t.root_person_id ? (rootNames.get(t.root_person_id) ?? null) : null,
      };
    }),
  };
}

/** 指定树里与"我"相关、且我没忽略过的未处理候选数 */
async function openCountOfTree(treeId: string, userId: string): Promise<number> {
  const row = await queryOne<{ n: number }>(
    `SELECT COUNT(DISTINCT c.id) AS n
       FROM candidates c
       JOIN persons a ON a.id = c.person_a_id
       JOIN persons b ON b.id = c.person_b_id
      WHERE c.status = 'open' AND (a.tree_id = ? OR b.tree_id = ?)
        AND NOT EXISTS (
          SELECT 1 FROM candidate_consents cc
           WHERE cc.candidate_id = c.id AND cc.user_id = ? AND cc.decision = 'reject'
        )`,
    [treeId, treeId, userId],
  );
  return row?.n ?? 0;
}

/**
 * 对某棵树执行一次"寻找族人"。
 * 先占位（唯一键挡并发），再跑该树范围的匹配，最后回填结果数。
 */
export async function searchKin(
  userId: string,
  treeId: string,
): Promise<{ candidateCount: number; newPairs: number; ranAt: string; treeId: string }> {
  if (!treeId) throw new AppError('MISSING_TREE', '请先选择要寻找的族谱', 400);
  // 只能对自己的树发起（可读即可写这里不要求，避免误用别人的树消耗配额）
  await assertCanRead(treeId, userId);
  const mine = await queryOne<{ owner_id: string }>('SELECT owner_id FROM trees WHERE id = ?', [
    treeId,
  ]);
  if (!mine || mine.owner_id !== userId) {
    throw new AppError('FORBIDDEN', '只能对自己名下族谱发起寻找', 403);
  }

  const key = dayKeyOf();
  const id = newId();
  const ranAt = utcNow();
  const limited = dailyLimitEnabled();

  try {
    if (limited) {
      await execute(
        `INSERT INTO match_runs (id, user_id, tree_id, day_key, ran_at, candidate_count)
         VALUES (?, ?, ?, ?, ?, 0)`,
        [id, userId, treeId, key, ranAt],
      );
    } else {
      // 配额关闭：同一天重复跑只刷新那一条记录，不再被唯一键挡住
      await execute(
        `INSERT INTO match_runs (id, user_id, tree_id, day_key, ran_at, candidate_count)
         VALUES (?, ?, ?, ?, ?, 0)
         ON DUPLICATE KEY UPDATE ran_at = VALUES(ran_at), candidate_count = 0`,
        [id, userId, treeId, key, ranAt],
      );
    }
  } catch (e) {
    // 唯一键冲突 = 这棵树今天已经找过（含并发双击）
    const code = (e as { code?: string }).code;
    if (code === 'ER_DUP_ENTRY') {
      throw new AppError('ALREADY_RAN_TODAY', '这棵族谱今天已经找过了，明天再来', 429);
    }
    throw e;
  }

  const before = await openCountOfTree(treeId, userId);

  // 主动再找一次 = 我改主意了：撤掉本方之前对这些候选的「忽略」。
  // 只恢复本方（对方那侧的忽略照样保留），已经双方都作废的（dismissed）不碰。
  await execute(
    `DELETE cc FROM candidate_consents cc
       JOIN candidates c ON c.id = cc.candidate_id
       JOIN persons pa ON pa.id = c.person_a_id
       JOIN persons pb ON pb.id = c.person_b_id
      WHERE cc.user_id = ? AND cc.decision = 'reject' AND c.status = 'open'
        AND (pa.tree_id = ? OR pb.tree_id = ?)`,
    [userId, treeId, treeId],
  );

  const result = await computeCandidates(60, null, treeId);

  const after = await openCountOfTree(treeId, userId);

  await execute('UPDATE match_runs SET candidate_count = ? WHERE tree_id = ? AND day_key = ?', [
    after,
    treeId,
    key,
  ]);

  return {
    treeId,
    candidateCount: after,
    newPairs: Math.max(0, after - before),
    ranAt,
  };
}

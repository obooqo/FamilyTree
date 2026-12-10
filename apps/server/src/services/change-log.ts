import type { PoolConnection } from 'mysql2/promise';
import { query, withTransaction } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';

export type ChangeOp = 'create' | 'update' | 'delete' | 'fork' | 'relation_add' | 'relation_remove';

export interface ChangeEntry {
  treeId: string;
  personId: string;
  actorId: string | null;
  op: ChangeOp;
  field?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
}

/** 在已有事务里追加一条变更记录 */
export async function logChangeIn(conn: PoolConnection, entry: ChangeEntry): Promise<void> {
  await conn.query(
    `INSERT INTO person_changes
      (id, tree_id, person_id, actor_id, op, field_name, old_value, new_value, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      entry.treeId,
      entry.personId,
      entry.actorId,
      entry.op,
      entry.field ?? null,
      entry.oldValue ?? null,
      entry.newValue ?? null,
      utcNow(),
    ],
  );
}

/** 独立事务写一条（用于不带事务的简单场景） */
export async function logChange(entry: ChangeEntry): Promise<void> {
  await withTransaction((conn) => logChangeIn(conn, entry));
}

export interface ChangeView {
  id: string;
  personId: string;
  personName: string;
  actorId: string | null;
  actorEmail: string | null;
  op: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
}

/** 按族谱读变更记录，新的在前 */
export async function listChanges(treeId: string, limit = 200): Promise<ChangeView[]> {
  // 老版本 MySQL 对 LIMIT 占位符不友好，这里按整数直接拼接（已取整并限幅）
  const take = Math.min(Math.max(Math.trunc(limit), 1), 1000);
  const rows = await query<{
    id: string;
    person_id: string;
    actor_id: string | null;
    op: string;
    field_name: string | null;
    old_value: string | null;
    new_value: string | null;
    created_at: string;
    person_name: string | null;
    actor_email: string | null;
  }>(
    `SELECT c.id, c.person_id, c.actor_id, c.op, c.field_name, c.old_value, c.new_value, c.created_at,
            p.name AS person_name, u.email AS actor_email
       FROM person_changes c
       LEFT JOIN persons p ON p.id = c.person_id
       LEFT JOIN users u ON u.id = c.actor_id
      WHERE c.tree_id = ?
      ORDER BY c.seq DESC
      LIMIT ${take}`,
    [treeId],
  );

  return rows.map((r) => ({
    id: r.id,
    personId: r.person_id,
    personName: r.person_name ?? '(已删除)',
    actorId: r.actor_id,
    actorEmail: r.actor_email,
    op: r.op,
    field: r.field_name,
    oldValue: r.old_value,
    newValue: r.new_value,
    createdAt: r.created_at,
  }));
}

/** 字段级对比：把 update 拆成逐字段记录，便于回溯 */
export function diffFields(
  before: Record<string, string | number | null | undefined>,
  after: Record<string, string | number | null | undefined>,
): Array<{ field: string; oldValue: string | null; newValue: string | null }> {
  const out: Array<{ field: string; oldValue: string | null; newValue: string | null }> = [];
  for (const key of Object.keys(after)) {
    const a = before[key];
    const b = after[key];
    const sa = a === undefined || a === null ? null : String(a);
    const sb = b === undefined || b === null ? null : String(b);
    if (sa !== sb) out.push({ field: key, oldValue: sa, newValue: sb });
  }
  return out;
}

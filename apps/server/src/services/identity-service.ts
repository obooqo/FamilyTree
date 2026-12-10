import type { PoolConnection } from 'mysql2/promise';
import { query } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';

/**
 * 跨树同一人档案。
 *
 * 一个 identity 代表"族谱里的同一个人"，它可以对应多棵树里的多条人物记录（分身）。
 * 融合时建立，之后长期有效：改名字不改对位，删记录才需要处理。
 */

/** 取某个人物记录所属的身份 */
export async function identityOfPerson(personId: string): Promise<string | null> {
  const row = await query<{ identity_id: string }>(
    'SELECT identity_id FROM identity_members WHERE person_id = ?',
    [personId],
  );
  return row[0]?.identity_id ?? null;
}

/** 批量取身份映射：person_id -> identity_id */
export async function identityMapOf(personIds: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (personIds.length === 0) return map;
  const ph = personIds.map(() => '?').join(',');
  const rows = await query<{ person_id: string; identity_id: string }>(
    `SELECT person_id, identity_id FROM identity_members WHERE person_id IN (${ph})`,
    personIds,
  );
  for (const r of rows) map.set(r.person_id, r.identity_id);
  return map;
}

/** 把若干人物记录绑到同一身份；identityId 为空则新建 */
export async function bindIdentity(
  conn: PoolConnection,
  personIds: string[],
  opts: { identityId?: string | null; treeIdOf: (personId: string) => string },
): Promise<string> {
  const identityId = opts.identityId ?? newId();
  const now = utcNow();

  if (!opts.identityId) {
    await conn.query('INSERT INTO identities (id, created_at) VALUES (?, ?)', [identityId, now]);
  }

  for (const pid of personIds) {
    await conn.query(
      `INSERT INTO identity_members (person_id, identity_id, tree_id, created_at)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE identity_id = VALUES(identity_id)`,
      [pid, identityId, opts.treeIdOf(pid), now],
    );
  }
  return identityId;
}

export interface IdentityMemberView {
  personId: string;
  treeId: string;
  treeTitle: string;
  name: string;
  birthYear: number;
  nativePlace: string;
  isDeleted: boolean;
}

/** 查某个身份下的所有分身 */
export async function membersOfIdentity(identityId: string): Promise<IdentityMemberView[]> {
  const rows = await query<{
    person_id: string;
    tree_id: string;
    title: string;
    name: string;
    birth_year: number;
    native_place: string;
    is_deleted: number;
  }>(
    `SELECT m.person_id, m.tree_id, t.title, p.name, p.birth_year, p.native_place, p.is_deleted
       FROM identity_members m
       JOIN trees t ON t.id = m.tree_id
       LEFT JOIN persons p ON p.id = m.person_id
      WHERE m.identity_id = ?
      ORDER BY m.created_at`,
    [identityId],
  );
  return rows
    .filter((r) => r.person_id)
    .map((r) => ({
      personId: r.person_id,
      treeId: r.tree_id,
      treeTitle: r.title,
      name: r.name ?? '',
      birthYear: r.birth_year ?? 0,
      nativePlace: r.native_place ?? '',
      isDeleted: r.is_deleted === 1,
    }));
}

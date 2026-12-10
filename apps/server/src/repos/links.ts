import { query, queryOne, withTransaction } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';

export interface LinkRow {
  id: string;
  tree_id: string;
  local_person_id: string;
  target_tree_id: string;
  target_person_id: string;
  snapshot: string | null;
  confirmed_by: string;
  created_at: string;
}

/**
 * 建立 same-as 链接。
 * 冲突保护：同一对节点不重复建立；自己与自己不建立。
 */
export async function createLink(params: {
  treeId: string;
  localPersonId: string;
  targetTreeId: string;
  targetPersonId: string;
  snapshot?: string | null;
  confirmedBy: string;
}): Promise<{ id: string }> {
  const { treeId, localPersonId, targetTreeId, targetPersonId, confirmedBy } = params;

  if (localPersonId === targetPersonId) {
    throw Object.assign(new Error('不能与自身建立同一人链接'), {
      code: 'SELF_LINK',
      statusCode: 400,
    });
  }

  const dup = await queryOne<{ id: string }>(
    `SELECT id FROM same_as_links
     WHERE (local_person_id = ? AND target_person_id = ?)
        OR (local_person_id = ? AND target_person_id = ?) LIMIT 1`,
    [localPersonId, targetPersonId, targetPersonId, localPersonId],
  );
  if (dup) return { id: dup.id };

  const id = newId();
  await withTransaction(async (conn) => {
    await conn.query(
      `INSERT INTO same_as_links
        (id, tree_id, local_person_id, target_tree_id, target_person_id, snapshot, confirmed_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        treeId,
        localPersonId,
        targetTreeId,
        targetPersonId,
        params.snapshot ?? null,
        confirmedBy,
        utcNow(),
      ],
    );
  });

  return { id };
}

/** 撤销链接（unlink） */
export async function deleteLink(linkId: string): Promise<void> {
  await withTransaction(async (conn) => {
    await conn.query('DELETE FROM same_as_links WHERE id = ?', [linkId]);
  });
}

export async function listAll(): Promise<LinkRow[]> {
  return query<LinkRow>('SELECT * FROM same_as_links');
}

export async function listByPerson(personId: string): Promise<LinkRow[]> {
  return query<LinkRow>(
    `SELECT * FROM same_as_links WHERE local_person_id = ? OR target_person_id = ?`,
    [personId, personId],
  );
}

import { query, queryOne, withTransaction } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';

export interface TreeRow {
  id: string;
  owner_id: string;
  title: string;
  visibility: string;
  forked_from_tree: string | null;
  forked_at_snapshot: string | null;
  created_at: string;
}

/** 创建一棵树 */
export async function createTree(ownerId: string, title: string): Promise<TreeRow> {
  const clean = (title ?? '').trim();
  if (clean.length === 0 || clean.length > 128) {
    throw Object.assign(new Error('谱名必填且不超过 128 字'), {
      code: 'INVALID_TITLE',
      statusCode: 400,
    });
  }
  const id = newId();
  await withTransaction(async (conn) => {
    await conn.query(
      `INSERT INTO trees (id, owner_id, title, visibility, forked_from_tree, forked_at_snapshot, created_at)
       VALUES (?, ?, ?, 'private', NULL, NULL, ?)`,
      [id, ownerId, clean, utcNow()],
    );
  });
  return {
    id,
    owner_id: ownerId,
    title: clean,
    visibility: 'private',
    forked_from_tree: null,
    forked_at_snapshot: null,
    created_at: utcNow(),
  };
}

export async function listByOwner(ownerId: string): Promise<TreeRow[]> {
  return query<TreeRow>(
    'SELECT * FROM trees WHERE owner_id = ? ORDER BY created_at DESC',
    [ownerId],
  );
}

export async function findById(treeId: string): Promise<TreeRow | null> {
  return queryOne<TreeRow>('SELECT * FROM trees WHERE id = ?', [treeId]);
}

/**
 * 断言用户对树有写权限。
 * 当前模型：树归个人所有，只有 owner 可写（协作与分支编辑留待权限模型扩展）。
 */
export async function assertCanWrite(treeId: string, userId: string): Promise<TreeRow> {
  const tree = await findById(treeId);
  if (!tree) {
    throw Object.assign(new Error('族谱不存在'), { code: 'NOT_FOUND', statusCode: 404 });
  }
  if (tree.owner_id !== userId) {
    throw Object.assign(new Error('无权修改该族谱'), { code: 'FORBIDDEN', statusCode: 403 });
  }
  return tree;
}

/** 断言用户至少可读（私有树仅 owner 可读） */
export async function assertCanRead(
  treeId: string,
  userId: string | null,
): Promise<TreeRow> {
  const tree = await findById(treeId);
  if (!tree) {
    throw Object.assign(new Error('族谱不存在'), { code: 'NOT_FOUND', statusCode: 404 });
  }
  if (tree.visibility === 'public' || tree.visibility === 'unlisted') return tree;
  if (!userId || tree.owner_id !== userId) {
    throw Object.assign(new Error('无权查看该族谱'), { code: 'FORBIDDEN', statusCode: 403 });
  }
  return tree;
}

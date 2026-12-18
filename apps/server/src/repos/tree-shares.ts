import { execute, query, queryOne } from '../db/pool.js';
import { newId, newToken, utcNow } from '../lib/crypto.js';

export interface TreeShareRow {
  id: string;
  tree_id: string;
  token: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}

/** 当前有效的分享（未撤销、未过期） */
export async function getActiveShare(treeId: string): Promise<TreeShareRow | null> {
  const now = utcNow();
  return queryOne<TreeShareRow>(
    `SELECT * FROM tree_shares
     WHERE tree_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
     ORDER BY created_at DESC LIMIT 1`,
    [treeId, now],
  );
}

/**
 * 生成新分享链接（轮换）：旧的未撤销分享全部作废，同一棵树同时只有一条有效链接。
 * expiresInDays 不传或 null 表示长期有效，直到手动撤销。
 */
export async function rotateShare(
  treeId: string,
  userId: string,
  expiresInDays?: number | null,
): Promise<TreeShareRow> {
  const now = utcNow();
  await execute(
    'UPDATE tree_shares SET revoked_at = ? WHERE tree_id = ? AND revoked_at IS NULL',
    [now, treeId],
  );
  const id = newId();
  const token = newToken(); // 256 位随机，base64url（43 字符）
  const expiresAt =
    typeof expiresInDays === 'number' && expiresInDays > 0
      ? utcNow(expiresInDays * 24 * 60)
      : null;
  await execute(
    `INSERT INTO tree_shares (id, tree_id, token, created_by, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    [id, treeId, token, userId, now, expiresAt],
  );
  return {
    id,
    tree_id: treeId,
    token,
    created_by: userId,
    created_at: now,
    expires_at: expiresAt,
    revoked_at: null,
  };
}

/** 撤销某棵树的全部有效分享，返回撤销条数 */
export async function revokeShares(treeId: string): Promise<number> {
  return execute(
    'UPDATE tree_shares SET revoked_at = ? WHERE tree_id = ? AND revoked_at IS NULL',
    [utcNow(), treeId],
  );
}

/** 按 token 找有效分享 */
export async function findActiveShareByToken(token: string): Promise<TreeShareRow | null> {
  if (!token || token.length < 16 || token.length > 128) return null;
  const now = utcNow();
  return queryOne<TreeShareRow>(
    `SELECT * FROM tree_shares
     WHERE token = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
     LIMIT 1`,
    [token, now],
  );
}

/** 只读：某人拥有的树是否有有效分享（测试/体检用） */
export async function listSharesOfTree(treeId: string): Promise<TreeShareRow[]> {
  return query<TreeShareRow>(
    'SELECT * FROM tree_shares WHERE tree_id = ? ORDER BY created_at DESC',
    [treeId],
  );
}
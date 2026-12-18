import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../lib/auth.js';
import { assertCanWrite, createTree, listByOwner } from '../repos/trees.js';
import { getActiveShare, revokeShares, rotateShare } from '../repos/tree-shares.js';
import { AppError } from '../db/pool.js';

function shareView(s: { token: string; created_at: string; expires_at: string | null }) {
  return { token: s.token, createdAt: s.created_at, expiresAt: s.expires_at };
}

export const treeRoutes: FastifyPluginAsync = async (app) => {
  /** 我拥有的树 */
  app.get('/trees', async (req) => {
    const user = await requireUser(req);
    const rows = await listByOwner(user.id);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      visibility: r.visibility,
      createdAt: r.created_at,
      forkedFrom: r.forked_from_tree,
    }));
  });

  /** 新建树 */
  app.post<{ Body: { title?: string } }>('/trees', async (req) => {
    const user = await requireUser(req);
    const tree = await createTree(user.id, req.body?.title ?? '');
    return { id: tree.id, title: tree.title, visibility: tree.visibility };
  });

  /** 当前只读分享（仅 owner 可见；已撤销/已过期返回 null） */
  app.get<{ Params: { treeId: string } }>('/trees/:treeId/share', async (req) => {
    const user = await requireUser(req);
    await assertCanWrite(req.params.treeId, user.id);
    const s = await getActiveShare(req.params.treeId);
    return { share: s ? shareView(s) : null };
  });

  /** 生成/轮换只读分享链接：旧的立即失效，同一棵树同时只有一条有效链接 */
  app.post<{ Params: { treeId: string }; Body: { expiresInDays?: number | null } }>(
    '/trees/:treeId/share',
    async (req) => {
      const user = await requireUser(req);
      await assertCanWrite(req.params.treeId, user.id);
      const raw = req.body?.expiresInDays;
      let days: number | null = null;
      if (raw !== undefined && raw !== null) {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 3650) {
          throw new AppError('INVALID_EXPIRES', '有效期需为 1–3650 天，或留空表示长期有效', 400);
        }
        days = n;
      }
      const s = await rotateShare(req.params.treeId, user.id, days);
      return { share: shareView(s) };
    },
  );

  /** 撤销只读分享 */
  app.delete<{ Params: { treeId: string } }>('/trees/:treeId/share', async (req) => {
    const user = await requireUser(req);
    await assertCanWrite(req.params.treeId, user.id);
    const revoked = await revokeShares(req.params.treeId);
    return { ok: true, revoked };
  });
};
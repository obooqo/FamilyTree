import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../lib/auth.js';
import { createTree, listByOwner } from '../repos/trees.js';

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
};

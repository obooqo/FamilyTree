import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../lib/auth.js';
import { assertCanRead, assertCanWrite } from '../repos/trees.js';
import {
  acceptEvent,
  ignoreEvent,
  listEvents,
  listLinksOfTree,
  revokeTreeLink,
  scanTreeLinks,
} from '../services/tree-link-service.js';

/**
 * 融合之后的长效关联：查看关联树、处理对方的变化、解绑。
 */
export const treeLinkRoutes: FastifyPluginAsync = async (app) => {
  /** 本树与哪些树关联着 */
  app.get<{ Params: { treeId: string } }>('/trees/:treeId/links', async (req) => {
    const user = await requireUser(req);
    await assertCanRead(req.params.treeId, user.id);
    return listLinksOfTree(req.params.treeId);
  });

  /** 解绑：两棵树退回普通关系，对位档案保留 */
  app.delete<{ Params: { linkId: string }; Querystring: { treeId?: string } }>(
    '/tree-links/:linkId',
    async (req) => {
      const user = await requireUser(req);
      const treeId = req.query.treeId;
      if (!treeId) {
        throw Object.assign(new Error('缺少 treeId'), { code: 'MISSING_TREE', statusCode: 400 });
      }
      await assertCanWrite(treeId, user.id);
      await revokeTreeLink(req.params.linkId, treeId);
      return { ok: true };
    },
  );

  /** 对方流过来的变化（默认只看待处理） */
  app.get<{
    Params: { treeId: string };
    Querystring: { status?: string };
  }>('/trees/:treeId/link-events', async (req) => {
    const user = await requireUser(req);
    await assertCanRead(req.params.treeId, user.id);
    return listEvents(req.params.treeId, req.query.status ?? 'pending');
  });

  /** 手动扫一次（数据量大时可定时调用） */
  app.post<{ Params: { treeId: string } }>('/trees/:treeId/link-events/scan', async (req) => {
    const user = await requireUser(req);
    await assertCanWrite(req.params.treeId, user.id);
    const created = await scanTreeLinks(req.params.treeId);
    return { created };
  });

  /** 接受一条变化：落到本树 */
  app.post<{ Params: { eventId: string }; Body: { treeId?: string } }>(
    '/link-events/:eventId/accept',
    async (req) => {
      const user = await requireUser(req);
      const treeId = req.body?.treeId;
      if (!treeId) {
        throw Object.assign(new Error('缺少 treeId'), { code: 'MISSING_TREE', statusCode: 400 });
      }
      await assertCanWrite(treeId, user.id);
      await acceptEvent(req.params.eventId, treeId);
      return { ok: true };
    },
  );

  /** 忽略一条变化 */
  app.post<{ Params: { eventId: string }; Body: { treeId?: string } }>(
    '/link-events/:eventId/ignore',
    async (req) => {
      const user = await requireUser(req);
      const treeId = req.body?.treeId;
      if (!treeId) {
        throw Object.assign(new Error('缺少 treeId'), { code: 'MISSING_TREE', statusCode: 400 });
      }
      await assertCanWrite(treeId, user.id);
      await ignoreEvent(req.params.eventId, treeId);
      return { ok: true };
    },
  );
};

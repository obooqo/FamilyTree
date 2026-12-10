import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../lib/auth.js';
import {
  computeVirtualTree,
  confirmCandidate,
  dismissCandidate,
  listCandidates,
  listConsolidations,
  revokeLink,
} from '../services/matching-service.js';
import { matchStatus, searchKin } from '../services/match-run-service.js';
import { listMessages, markRead, postMessage } from '../services/message-service.js';

export const matchingRoutes: FastifyPluginAsync = async (app) => {
  /** 某条候选的站内私信 */
  app.get<{ Params: { candidateId: string } }>(
    '/candidates/:candidateId/messages',
    async (req) => {
      const user = await requireUser(req);
      const list = await listMessages(req.params.candidateId, user.id);
      await markRead(req.params.candidateId, user.id);
      return list;
    },
  );

  /** 发送站内私信 */
  app.post<{ Params: { candidateId: string }; Body: { body?: string } }>(
    '/candidates/:candidateId/messages',
    async (req) => {
      const user = await requireUser(req);
      const result = await postMessage(
        req.params.candidateId,
        user.id,
        req.body?.body ?? '',
      );
      return { ok: true, ...result };
    },
  );

  /** 某棵树的跨树合体情况 */
  app.get<{ Params: { treeId: string } }>(
    '/trees/:treeId/consolidations',
    async (req) => {
      const user = await requireUser(req);
      return listConsolidations(req.params.treeId, user.id);
    },
  );

  /** 候选列表（只返回当前用户参与的候选） */
  app.get<{ Querystring: { treeId?: string; limit?: string } }>(
    '/candidates',
    async (req) => {
      const user = await requireUser(req);
      const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
      return listCandidates(user.id, req.query.treeId, limit);
    },
  );

  /** 确认候选：同一 owner 立即生效，跨账号需对方也确认 */
  app.post<{ Params: { candidateId: string } }>(
    '/candidates/:candidateId/confirm',
    async (req) => {
      const user = await requireUser(req);
      const result = await confirmCandidate(req.params.candidateId, user.id);
      return { ok: true, ...result };
    },
  );

  /** 拒绝候选 */
  app.post<{ Params: { candidateId: string } }>(
    '/candidates/:candidateId/dismiss',
    async (req) => {
      const user = await requireUser(req);
      await dismissCandidate(req.params.candidateId, user.id);
      return { ok: true };
    },
  );

  /** 撤销链接（unlink） */
  app.delete<{ Params: { linkId: string } }>('/links/:linkId', async (req) => {
    const user = await requireUser(req);
    await revokeLink(req.params.linkId, user.id);
    return { ok: true };
  });

  /** 虚拟树投影（只包含与我相关的分量） */
  app.get('/virtual-tree', async (req) => {
    const user = await requireUser(req);
    return computeVirtualTree(user.id);
  });

  /** 我名下每棵树今天还能不能"寻找族人" */
  app.get('/matching/status', async (req) => {
    const user = await requireUser(req);
    return matchStatus(user.id);
  });

  /**
   * 寻找族人：对指定树触发一次，按树每天一次。
   * 只拿这棵树的始祖去比，不扫全库。
   */
  app.post<{ Body: { treeId?: string } }>('/matching/search', async (req) => {
    const user = await requireUser(req);
    return searchKin(user.id, req.body?.treeId ?? '');
  });

  /** 兼容旧入口；必须带 treeId，否则 400 */
  app.post<{ Body: { treeId?: string } }>('/matching/run', async (req) => {
    const user = await requireUser(req);
    return searchKin(user.id, req.body?.treeId ?? '');
  });
};

import type { FastifyPluginAsync } from 'fastify';
import type { RelationKind } from '@familytree/core';
import { requireUser } from '../lib/auth.js';
import {
  createRelation,
  deleteRelation,
  findRelationRow,
  listByTree,
} from '../repos/relations.js';
import { assertCanRead, assertCanWrite } from '../repos/trees.js';
import { onTreeChanged, onTreeTouched } from '../queue/match-queue.js';

export const relationRoutes: FastifyPluginAsync = async (app) => {
  /** 树内关系列表 */
  app.get<{ Params: { treeId: string } }>('/trees/:treeId/relations', async (req) => {
    const user = await requireUser(req);
    await assertCanRead(req.params.treeId, user.id);
    const rows = await listByTree(req.params.treeId);
    return rows.map((r) => ({
      id: r.id,
      aId: r.a_id,
      bId: r.b_id,
      kind: r.kind,
    }));
  });

  /** 建立关系 */
  app.post<{
    Params: { treeId: string };
    Body: { aId?: string; bId?: string; kind?: RelationKind };
  }>('/trees/:treeId/relations', async (req, reply) => {
    const user = await requireUser(req);
    await assertCanWrite(req.params.treeId, user.id);

    const result = await createRelation(
      req.params.treeId,
      req.body?.aId ?? '',
      req.body?.bId ?? '',
      (req.body?.kind ?? 'parent') as RelationKind,
      user.id,
    );
    // 父子关系会改变该树的始祖；匹配本身改为手动触发，这里只做维护
    await onTreeChanged(req.body?.aId ?? null);
    reply.code(201);
    return result;
  });

  /** 删除关系（仅树 owner） */
  app.delete<{ Params: { relationId: string } }>('/relations/:relationId', async (req) => {
    const user = await requireUser(req);
    const row = await findRelationRow(req.params.relationId);
    if (!row) {
      throw Object.assign(new Error('关系不存在'), { code: 'NOT_FOUND', statusCode: 404 });
    }
    await assertCanWrite(row.tree_id, user.id);
    await deleteRelation(req.params.relationId, user.id);
    // 解除父子关系会让始祖回落，需要重算
    await onTreeTouched(row.tree_id);
    return { ok: true };
  });
};

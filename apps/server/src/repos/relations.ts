import type { RelationKind } from '@familytree/core';
import { query, queryOne, withTransaction } from '../db/pool.js';
import { newId } from '../lib/crypto.js';
import { logChangeIn } from '../services/change-log.js';

export interface RelationRow {
  id: string;
  tree_id: string;
  a_id: string;
  b_id: string;
  kind: RelationKind;
  note: string | null;
  is_deleted: number;
}

/**
 * 建立关系。
 * 规范化：三条边等价语义统一为「a --kind--> b」
 * - parent: a 的父/母是 b
 * - child:  a 的子/女是 b
 * - spouse: a 与 b 为配偶
 *
 * 配偶关系去重（无向），避免 A-B 与 B-A 重复入库。
 */
export async function createRelation(
  treeId: string,
  aId: string,
  bId: string,
  kind: RelationKind,
  actorId?: string | null,
): Promise<{ id: string }> {
  if (aId === bId) {
    throw Object.assign(new Error('不能把自己设为亲属'), { code: 'SELF_RELATION', statusCode: 400 });
  }
  // 关系只录「父/母」；配偶已改为人物的附属属性（spouses / person_spouses），不再走关系边。
  // 「子女」也不作为录入方向——先建人物，再给人物指父母，子女由父/母反查。
  if (kind !== 'parent') {
    throw Object.assign(
      new Error('关系只支持「父/母」；配偶请在人物信息里填写，子女请在子女身上指定父/母'),
      { code: 'INVALID_KIND', statusCode: 400 },
    );
  }

  // 两端都必须真实存在、且都在本树内。
  // 不校验会让「传错对象」「引用别的树的人」这类脏数据静默入库，直接污染后续匹配。
  const found = await query<{ id: string; name: string }>(
    'SELECT id, name FROM persons WHERE id IN (?, ?) AND tree_id = ? AND is_deleted = 0',
    [aId, bId, treeId],
  );
  const nameOf = new Map(found.map((r) => [r.id, r.name]));
  if (!nameOf.has(aId) || !nameOf.has(bId)) {
    throw Object.assign(
      new Error('关系双方必须是本族谱中已存在的人物'),
      { code: 'INVALID_PERSON', statusCode: 400 },
    );
  }

  const dup = await queryOne<{ id: string }>(
    `SELECT id FROM relations WHERE tree_id = ? AND a_id = ? AND b_id = ? AND kind = ? AND is_deleted = 0 LIMIT 1`,
    [treeId, aId, bId, kind],
  );
  if (dup) return { id: dup.id };

  const id = newId();
  await withTransaction(async (conn) => {
    await conn.query(
      `INSERT INTO relations (id, tree_id, a_id, b_id, kind, note, is_deleted)
       VALUES (?, ?, ?, ?, ?, NULL, 0)`,
      [id, treeId, aId, bId, kind],
    );
    // 关系变动也留痕：两个当事人都记一条，方便回看「这枝是怎么连上的」
    await logChangeIn(conn, {
      treeId,
      personId: aId,
      actorId: actorId ?? null,
      op: 'relation_add',
      field: kind,
      newValue: nameOf.get(bId) ?? bId,
    });
    await logChangeIn(conn, {
      treeId,
      personId: bId,
      actorId: actorId ?? null,
      op: 'relation_add',
      field: kind,
      newValue: nameOf.get(aId) ?? aId,
    });
  });

  return { id };
}

/** 删除关系（软删除） */
export async function deleteRelation(relationId: string, actorId?: string | null): Promise<void> {
  const row = await findRelationRow(relationId);
  await withTransaction(async (conn) => {
    await conn.query('UPDATE relations SET is_deleted = 1 WHERE id = ?', [relationId]);
    if (row) {
      await logChangeIn(conn, {
        treeId: row.tree_id,
        personId: row.a_id,
        actorId: actorId ?? null,
        op: 'relation_remove',
        field: row.kind,
        oldValue: row.b_id,
      });
    }
  });
}

export async function listByTree(treeId: string): Promise<RelationRow[]> {
  return query<RelationRow>(
    'SELECT id, tree_id, a_id, b_id, kind, note, is_deleted FROM relations WHERE tree_id = ? AND is_deleted = 0',
    [treeId],
  );
}

export async function listAll(): Promise<RelationRow[]> {
  return query<RelationRow>(
    'SELECT id, tree_id, a_id, b_id, kind, note, is_deleted FROM relations WHERE is_deleted = 0',
  );
}

export async function findRelationRow(relationId: string): Promise<RelationRow | null> {
  return queryOne<RelationRow>(
    'SELECT id, tree_id, a_id, b_id, kind, note, is_deleted FROM relations WHERE id = ? AND is_deleted = 0',
    [relationId],
  );
}

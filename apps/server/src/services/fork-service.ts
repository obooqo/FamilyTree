import { blockingKeys } from '@familytree/core';
import { query, queryOne, withTransaction } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';
import { refreshTreeRoot } from './root-service.js';
import { logChangeIn } from './change-log.js';
import { copySpousesIn, countSpousesIn } from '../repos/spouses.js';
import { copyAvatar, deleteAvatar } from '../lib/photo-storage.js';

interface PersonCopyRow {
  id: string;
  origin_tree_id: string | null;
  name: string;
  birth_year: number;
  birth_month: number | null;
  native_place: string;
  gender: string;
  email: string | null;
  bio: string | null;
  is_alive: number;
  note: string | null;
  photo_key: string | null;
}

interface RelationCopyRow {
  id: string;
  a_id: string;
  b_id: string;
  kind: string;
  note: string | null;
}

export interface ForkResult {
  /** 是否真的复制了（false 表示之前已复制过，幂等跳过） */
  copied: boolean;
  persons: number;
  relations: number;
  /** 随人物一起复制过去的配偶（姻亲）属性条数 */
  spouses: number;
}

/**
 * 把 source 树的全部内容复制进 target 树，让 target 树上长出一棵完整的大树。
 *
 * 融合锚点（两棵树里被判定为同一个人的那两个节点）在 target 里复用已有节点，
 * 不重复创建；source 里其他所有人物都新建一份副本挂在 target 树上。
 *
 * 同一对 (target, source) 只复制一次，由 tree_forks 保证幂等 —— 之后再确认
 * 同一条链接不会把对方的人再抄一遍。
 */
export async function forkTreeInto(
  targetTreeId: string,
  sourceTreeId: string,
  anchorTargetPersonId: string,
  anchorSourcePersonId: string,
): Promise<ForkResult> {
  if (targetTreeId === sourceTreeId) return { copied: false, persons: 0, relations: 0, spouses: 0 };

  const done = await queryOne<{ target_tree_id: string }>(
    'SELECT target_tree_id FROM tree_forks WHERE target_tree_id = ? AND source_tree_id = ?',
    [targetTreeId, sourceTreeId],
  );
  if (done) return { copied: false, persons: 0, relations: 0, spouses: 0 };

  const persons = await query<PersonCopyRow>(
    `SELECT id, origin_tree_id, name, birth_year, birth_month, native_place, gender, email, bio, is_alive, note, photo_key
       FROM persons
      WHERE is_deleted = 0
        AND (origin_tree_id = ? OR (origin_tree_id IS NULL AND tree_id = ?))`,
    [sourceTreeId, sourceTreeId],
  );
  if (persons.length === 0) return { copied: false, persons: 0, relations: 0, spouses: 0 };

  const anchorExists = persons.some((p) => p.id === anchorSourcePersonId);
  if (!anchorExists) return { copied: false, persons: 0, relations: 0, spouses: 0 };

  const relations = await query<RelationCopyRow>(
    `SELECT id, a_id, b_id, kind, note
       FROM relations WHERE tree_id = ? AND is_deleted = 0`,
    [sourceTreeId],
  );
  const idMap = new Map<string, string>();
  for (const p of persons) {
    idMap.set(p.id, p.id === anchorSourcePersonId ? anchorTargetPersonId : newId());
  }

  // 已有的身份档案：复制前先查一遍，避免把已经对位过的人再建一个身份
  const memberRows = await query<{ person_id: string; identity_id: string }>(
    `SELECT person_id, identity_id FROM identity_members
      WHERE person_id IN (${[...persons.map((p) => p.id), anchorTargetPersonId].map(() => '?').join(',')})`,
    [...persons.map((p) => p.id), anchorTargetPersonId],
  );
  const identOf = new Map(memberRows.map((r) => [r.person_id, r.identity_id]));

  const now = utcNow();
  let copiedRelations = 0;
  let copiedSpouses = 0;
  let newIdentities = 0;

  const bind = async (
    conn: Parameters<Parameters<typeof withTransaction>[0]>[0],
    personId: string,
    identityId: string,
    treeId: string,
  ): Promise<void> => {
    await conn.query(
      `INSERT INTO identity_members (person_id, identity_id, tree_id, created_at)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE identity_id = VALUES(identity_id)`,
      [personId, identityId, treeId, now],
    );
  };

  const copiedPhotoKeys: string[] = [];
  /** 目标树里已有同身份分身、直接复用而没有新建的人物（来源 id 集合） */
  const reusedSourceIds = new Set<string>();

  try {
  await withTransaction(async (conn) => {
    // 1) 锚点：两边被判定为同一个人的两个节点，归入同一个身份。
    //    两边此前各有不同身份档案时（多树先后融合过），把来源身份并入目标身份，
    //    避免同一个人长期挂着两份档案、后续对位产生歧义。
    const srcAnchorIdent = identOf.get(anchorSourcePersonId) ?? null;
    const tgtAnchorIdent = identOf.get(anchorTargetPersonId) ?? null;
    let anchorIdentity = tgtAnchorIdent ?? srcAnchorIdent;
    if (!anchorIdentity) {
      anchorIdentity = newId();
      await conn.query('INSERT INTO identities (id, created_at) VALUES (?, ?)', [anchorIdentity, now]);
      newIdentities += 1;
    } else if (srcAnchorIdent && tgtAnchorIdent && srcAnchorIdent !== tgtAnchorIdent) {
      await conn.query('UPDATE identity_members SET identity_id = ? WHERE identity_id = ?', [
        tgtAnchorIdent, srcAnchorIdent,
      ]);
      await conn.query('DELETE FROM identities WHERE id = ?', [srcAnchorIdent]);
      for (const [pid, ident] of identOf) {
        if (ident === srcAnchorIdent) identOf.set(pid, tgtAnchorIdent);
      }
    }
    await bind(conn, anchorTargetPersonId, anchorIdentity, targetTreeId);
    await bind(conn, anchorSourcePersonId, anchorIdentity, sourceTreeId);

    // 锚点两边是同一个人：目标这一侧还没录配偶时，把来源的配偶属性搬过来；
    // 已经录过的以目标为准，不覆盖（各改各的，不回流）。
    if ((await countSpousesIn(conn, anchorTargetPersonId)) === 0) {
      copiedSpouses += await copySpousesIn(conn, anchorSourcePersonId, anchorTargetPersonId);
    }

    // 锚点本身不新建节点：仅当目标锚点还没头像时，把来源头像复制一份过来
    const anchorSource = persons.find((p) => p.id === anchorSourcePersonId);
    if (anchorSource?.photo_key) {
      const [targetRows] = (await conn.query(
        'SELECT photo_key FROM persons WHERE id = ?',
        [anchorTargetPersonId],
      )) as unknown as [{ photo_key: string | null }[], unknown];
      if (!targetRows[0]?.photo_key) {
        const newPhotoKey = await copyAvatar(anchorSource.photo_key, targetTreeId, anchorTargetPersonId);
        if (newPhotoKey) {
          copiedPhotoKeys.push(newPhotoKey);
          await conn.query(
            'UPDATE persons SET photo_key = ?, updated_at = ? WHERE id = ?',
            [newPhotoKey, now, anchorTargetPersonId],
          );
          await logChangeIn(conn, {
            treeId: targetTreeId,
            personId: anchorTargetPersonId,
            actorId: null,
            op: 'update',
            field: 'photo',
            oldValue: '无照片',
            newValue: '有照片',
          });
        }
      }
    }

    // 2) 其余人物：目标树里已有同身份分身的直接复用（三角融合不产生重复人物），
    //    没有的才新建副本，并与来源记录归入同一身份
    for (const p of persons) {
      if (p.id === anchorSourcePersonId) continue; // 锚点复用 target 已有节点

      const sourceIdentity = identOf.get(p.id) ?? null;
      if (sourceIdentity) {
        const [existingRows] = (await conn.query(
          `SELECT m.person_id FROM identity_members m
             JOIN persons pp ON pp.id = m.person_id AND pp.is_deleted = 0
            WHERE m.identity_id = ? AND m.tree_id = ?
            ORDER BY m.created_at ASC LIMIT 1`,
          [sourceIdentity, targetTreeId],
        )) as unknown as [{ person_id: string }[], unknown];
        const existingId = existingRows[0]?.person_id ?? null;
        if (existingId && existingId !== p.id) {
          // 复用已有分身：不新建人物；配偶/头像只在目标缺失时补齐，不覆盖
          idMap.set(p.id, existingId);
          reusedSourceIds.add(p.id);
          if ((await countSpousesIn(conn, existingId)) === 0) {
            copiedSpouses += await copySpousesIn(conn, p.id, existingId);
          }
          if (p.photo_key) {
            const [photoRows] = (await conn.query(
              'SELECT photo_key FROM persons WHERE id = ?',
              [existingId],
            )) as unknown as [{ photo_key: string | null }[], unknown];
            if (!photoRows[0]?.photo_key) {
              const key = await copyAvatar(p.photo_key, targetTreeId, existingId);
              if (key) {
                copiedPhotoKeys.push(key);
                await conn.query('UPDATE persons SET photo_key = ?, updated_at = ? WHERE id = ?', [
                  key, now, existingId,
                ]);
              }
            }
          }
          continue;
        }
      }

      const pid = idMap.get(p.id)!;
      const copiedPhotoKey = await copyAvatar(p.photo_key, targetTreeId, pid);
      if (copiedPhotoKey) copiedPhotoKeys.push(copiedPhotoKey);
      // 融合只带族谱信息：联系电话与详细地址属于隐私，不随合谱复制出去；
      // 简介与生死状态跟着人走，邮箱/备注保持原有复制行为；头像物理复制一份独立文件
      await conn.query(
        `INSERT INTO persons
          (id, tree_id, origin_tree_id, name, birth_year, birth_month, native_place, gender, email, bio, is_alive, note, photo_key, source, is_deleted, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fork', 0, ?, ?)`,
        [
          pid,
          targetTreeId,
          p.origin_tree_id ?? sourceTreeId,
          p.name,
          p.birth_year,
          p.birth_month,
          p.native_place,
          p.gender,
          p.email,
          p.bio,
          p.is_alive,
          p.note,
          copiedPhotoKey,
          now,
          now,
        ],
      );
      const keys = [...new Set(blockingKeys({
        id: pid,
        treeId: targetTreeId,
        name: p.name,
        birthYear: p.birth_year,
        birthMonth: p.birth_month ?? null,
        nativePlace: p.native_place,
        gender: p.gender as 'male' | 'female',
      }))];
      for (const key of keys) {
        await conn.query('INSERT INTO block_keys (person_id, block_key) VALUES (?, ?)', [pid, key]);
      }
      // 姻亲是人物属性，不在关系边里，必须跟着人一起搬
      copiedSpouses += await copySpousesIn(conn, p.id, pid);

      let identity = identOf.get(p.id) ?? null;
      if (!identity) {
        identity = newId();
        await conn.query('INSERT INTO identities (id, created_at) VALUES (?, ?)', [identity, now]);
        newIdentities += 1;
        await bind(conn, p.id, identity, sourceTreeId);
      }
      await bind(conn, pid, identity, targetTreeId);
    }

    for (const r of relations) {
      const a = idMap.get(r.a_id);
      const b = idMap.get(r.b_id);
      if (!a || !b || a === b) continue;
      if (r.kind !== 'parent' && r.kind !== 'spouse') continue;
      // 复用分身时目标树可能已有同一条边，去重避免重复关系
      const [dupRows] = (await conn.query(
        `SELECT id FROM relations
          WHERE tree_id = ? AND a_id = ? AND b_id = ? AND kind = ? AND is_deleted = 0 LIMIT 1`,
        [targetTreeId, a, b, r.kind],
      )) as unknown as [{ id: string }[], unknown];
      if (dupRows.length > 0) continue;
      await conn.query(
        `INSERT INTO relations (id, tree_id, a_id, b_id, kind, note, is_deleted)
         VALUES (?, ?, ?, ?, ?, ?, 0)`,
        [newId(), targetTreeId, a, b, r.kind, r.note],
      );
      copiedRelations += 1;
    }

    await conn.query(
      'INSERT INTO tree_forks (target_tree_id, source_tree_id, copied_persons, created_at) VALUES (?, ?, ?, ?)',
      [targetTreeId, sourceTreeId, persons.length, now],
    );

    // 新建的副本各留一条变更记录，标明来自哪棵树；复用已有分身的不记（人没变）
    for (const p of persons) {
      if (p.id === anchorSourcePersonId || reusedSourceIds.has(p.id)) continue;
      await logChangeIn(conn, {
        treeId: targetTreeId,
        personId: idMap.get(p.id)!,
        actorId: null,
        op: 'fork',
        newValue: `来自 ${sourceTreeId}`,
      });
    }
  });
  } catch (e) {
    // 事务失败：清掉本次已落盘的头像副本，避免产生孤儿文件
    for (const key of copiedPhotoKeys) await deleteAvatar(key);
    throw e;
  }

  await refreshTreeRoot(targetTreeId);

  return { copied: true, persons: persons.length, relations: copiedRelations, spouses: copiedSpouses };
}

/**
 * 一对树融合：双向各复制一份，让双方各自持有一棵完整的大树。
 * 之后各改各的，不回流。
 */
export async function forkPair(args: {
  treeA: string;
  personA: string;
  treeB: string;
  personB: string;
}): Promise<{ intoA: ForkResult; intoB: ForkResult }> {
  const intoA = await forkTreeInto(args.treeA, args.treeB, args.personA, args.personB);
  const intoB = await forkTreeInto(args.treeB, args.treeA, args.personB, args.personA);
  return { intoA, intoB };
}

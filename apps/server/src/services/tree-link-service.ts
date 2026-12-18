import { blockingKeys } from '@familytree/core';
import { query, queryOne, withTransaction, AppError, assertStorable } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';
import { logChangeIn } from './change-log.js';
import { refreshTreeRoot } from './root-service.js';
import { copySpousesIn, replaceSpousesIn, describeSpousesIn } from '../repos/spouses.js';
import type { SpouseInput } from '../repos/spouses.js';
import { copyAvatar, deleteAvatar } from '../lib/photo-storage.js';
import { softDeletePerson, collectDescendants } from '../repos/persons.js';
import { createRelation } from '../repos/relations.js';

/**
 * 融合之后的长效关联。
 *
 * 融合只负责"建立关联"，之后的一致性由关联持续维护：
 * - 一侧新增人物/关系 → 另一侧收到待确认项（notify 模式）或自动同步（sync 模式）
 * - 字段修改 → 双方都改过时标为冲突，不静默覆盖
 * - 删除 → 只提示
 *
 * 增量判断不需要基线快照：person_changes 的自增 seq 就是游标。
 */

export interface TreeLinkRow {
  id: string;
  tree_a: string;
  tree_b: string;
  mode: string;
  status: string;
  a_cursor_seq: number;
  b_cursor_seq: number;
  created_at: string;
  revoked_at: string | null;
}

const orderPair = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x]);

/** 建立关联（幂等）：一对树只有一条记录。同一个 owner 的两棵树不建关联，各管各的 */
export async function ensureTreeLink(
  treeA: string,
  treeB: string,
  mode: 'notify' | 'sync' = 'notify',
): Promise<string | null> {
  const [a, b] = orderPair(treeA, treeB);

  const owners = await query<{ id: string; owner_id: string }>(
    'SELECT id, owner_id FROM trees WHERE id IN (?, ?)',
    [a, b],
  );
  const sameOwner =
    owners.length === 2 && owners[0]!.owner_id === owners[1]!.owner_id;

  const existing = await queryOne<TreeLinkRow>(
    'SELECT * FROM tree_links WHERE tree_a = ? AND tree_b = ?',
    [a, b],
  );

  if (sameOwner) {
    // 同一个账号下的树：内容融合过就各自维护，不产生关联变动
    if (existing && existing.status === 'active') {
      await query(
        "UPDATE tree_links SET status = 'revoked', revoked_at = ? WHERE id = ?",
        [utcNow(), existing.id],
      );
    }
    return null;
  }

  if (existing) {
    if (existing.status !== 'active') {
      await query("UPDATE tree_links SET status = 'active', revoked_at = NULL WHERE id = ?", [
        existing.id,
      ]);
    }
    return existing.id;
  }

  const id = newId();
  await query(
    `INSERT INTO tree_links
      (id, tree_a, tree_b, mode, status, a_cursor_seq, b_cursor_seq, created_at, revoked_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?, NULL)`,
    [id, a, b, mode, await maxSeq(), await maxSeq(), utcNow()],
  );
  return id;
}

async function maxSeq(): Promise<number> {
  const row = await queryOne<{ m: number | null }>('SELECT MAX(seq) AS m FROM person_changes');
  return Number(row?.m ?? 0);
}

export async function listLinksOfTree(treeId: string): Promise<
  Array<{ id: string; peerTreeId: string; peerTitle: string; mode: string; status: string; createdAt: string }>
> {
  const rows = await query<TreeLinkRow>(
    `SELECT l.* FROM tree_links l
       JOIN trees ta ON ta.id = l.tree_a
       JOIN trees tb ON tb.id = l.tree_b
      WHERE (l.tree_a = ? OR l.tree_b = ?)
        AND l.status = 'active'
        AND ta.owner_id <> tb.owner_id`,
    [treeId, treeId],
  );
  const out = [];
  for (const r of rows) {
    const peer = r.tree_a === treeId ? r.tree_b : r.tree_a;
    const t = await queryOne<{ title: string }>('SELECT title FROM trees WHERE id = ?', [peer]);
    out.push({
      id: r.id,
      peerTreeId: peer,
      peerTitle: t?.title ?? '',
      mode: r.mode,
      status: r.status,
      createdAt: r.created_at,
    });
  }
  return out;
}

export async function revokeTreeLink(linkId: string, treeId: string): Promise<void> {
  const row = await queryOne<TreeLinkRow>('SELECT * FROM tree_links WHERE id = ?', [linkId]);
  if (!row) throw Object.assign(new Error('关联不存在'), { code: 'NOT_FOUND', statusCode: 404 });
  if (row.tree_a !== treeId && row.tree_b !== treeId) {
    throw Object.assign(new Error('与该关联无关'), { code: 'FORBIDDEN', statusCode: 403 });
  }
  await query(
    "UPDATE tree_links SET status = 'revoked', revoked_at = ? WHERE id = ?",
    [utcNow(), linkId],
  );
}

export type EventKind = 'new_person' | 'field_change' | 'deletion' | 'new_relation' | 'remove_relation';

/** 不外流的字段：联系方式与精确住址只在本树可见 */
const PRIVATE_FIELDS = new Set(['phone', 'address']);

/** 扫描某棵树的关联，把对方的增量落成待确认项；返回新生成条数 */
export async function scanTreeLinks(treeId: string): Promise<number> {
  const links = await query<TreeLinkRow>(
    `SELECT l.* FROM tree_links l
       JOIN trees ta ON ta.id = l.tree_a
       JOIN trees tb ON tb.id = l.tree_b
      WHERE (l.tree_a = ? OR l.tree_b = ?)
        AND l.status = 'active'
        AND ta.owner_id <> tb.owner_id`,
    [treeId, treeId],
  );
  let created = 0;
  for (const link of links) {
    // 游标语义：a_cursor_seq = A 侧已扫到的变更序号，b_cursor_seq = B 侧
    if (link.tree_a === treeId) {
      created += await scanDirection(link, treeId, link.tree_b, 'a_cursor_seq');
    }
    if (link.tree_b === treeId) {
      created += await scanDirection(link, treeId, link.tree_a, 'b_cursor_seq');
    }
  }
  return created;
}

/** 扫描一个方向：from 树的增量 → to 树的待办 */
async function scanDirection(
  link: TreeLinkRow,
  fromTree: string,
  toTree: string,
  cursorField: 'a_cursor_seq' | 'b_cursor_seq',
): Promise<number> {
  const cursor = Number(link[cursorField]);
  const changes = await query<{
    seq: number;
    person_id: string;
    op: string;
    field_name: string | null;
    old_value: string | null;
    new_value: string | null;
    created_at: string;
  }>(
    `SELECT seq, person_id, op, field_name, old_value, new_value, created_at
       FROM person_changes
      WHERE tree_id = ? AND seq > ?
      ORDER BY seq ASC`,
    [fromTree, cursor],
  );
  if (changes.length === 0) return 0;

  const nameCache = new Map<string, string>();
  const nameOf = async (pid: string): Promise<string> => {
    if (nameCache.has(pid)) return nameCache.get(pid)!;
    const r = await queryOne<{ name: string }>('SELECT name FROM persons WHERE id = ?', [pid]);
    const n = r?.name ?? '(已删除)';
    nameCache.set(pid, n);
    return n;
  };

  let created = 0;
  let maxSeen = cursor;

  for (const c of changes) {
    maxSeen = Math.max(maxSeen, Number(c.seq));

    if (c.op === 'fork') continue; // 复制本身不是"变化"

    // 联系电话、详细地址属于隐私：只留在本树，不推给关联谱
    if (c.field_name && PRIVATE_FIELDS.has(c.field_name)) continue;

    const peer = await peerOf(c.person_id, toTree);
    const name = await nameOf(c.person_id);

    if (c.op === 'create') {
      // 对方已经有分身说明这边不是新面孔，跳过
      if (peer) continue;
      created += await addEvent({
        link, fromTree, toTree, kind: 'new_person', personId: c.person_id,
        peerId: null, name, field: null, oldValue: null, newValue: null, conflict: false,
      });
      continue;
    }

    if (c.op === 'delete') {
      if (!peer) continue;
      created += await addEvent({
        link, fromTree, toTree, kind: 'deletion', personId: c.person_id,
        peerId: peer, name, field: null, oldValue: null, newValue: null, conflict: false,
      });
      continue;
    }

    if (c.op === 'relation_add' || c.op === 'relation_remove') {
      if (!peer) continue;
      const kind: EventKind = c.op === 'relation_add' ? 'new_relation' : 'remove_relation';
      created += await addEvent({
        link, fromTree, toTree, kind, personId: c.person_id, peerId: peer, name,
        field: c.field_name, oldValue: c.old_value, newValue: c.new_value, conflict: false,
      });
      continue;
    }

    // update：逐字段
    if (!peer) continue; // 对方还没有这个人，等 new_person 处理完再说

    const peerChanged = await queryOne<{ seq: number }>(
      `SELECT seq FROM person_changes
        WHERE tree_id = ? AND person_id = ? AND field_name = ? AND seq > ?
        ORDER BY seq DESC LIMIT 1`,
      [toTree, peer, c.field_name, cursor],
    );

    created += await addEvent({
      link, fromTree, toTree, kind: 'field_change', personId: c.person_id, peerId: peer, name,
      field: c.field_name, oldValue: c.old_value, newValue: c.new_value,
      conflict: !!peerChanged,
    });
  }

  if (maxSeen > cursor) {
    await query(`UPDATE tree_links SET ${cursorField} = ? WHERE id = ?`, [maxSeen, link.id]);
  }
  return created;
}

/** 找某人在目标树里的分身：只认未删除的记录，按建档先后取最早一条，保证确定性 */
async function peerOf(personId: string, toTree: string): Promise<string | null> {
  const row = await query<{ person_id: string }>(
    `SELECT m.person_id FROM identity_members m
       JOIN identity_members me ON me.identity_id = m.identity_id
       JOIN persons p ON p.id = m.person_id AND p.is_deleted = 0
      WHERE me.person_id = ? AND m.tree_id = ?
      ORDER BY m.created_at ASC LIMIT 1`,
    [personId, toTree],
  );
  return row[0]?.person_id ?? null;
}

async function addEvent(args: {
  link: TreeLinkRow;
  fromTree: string;
  toTree: string;
  kind: EventKind;
  personId: string;
  peerId: string | null;
  name: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  conflict: boolean;
}): Promise<number> {
  // 同一条待办不重复生成
  const dup = await queryOne<{ id: string }>(
    `SELECT id FROM tree_link_events
      WHERE link_id = ? AND person_id = ? AND kind = ? AND status = 'pending'
        AND COALESCE(field_name,'') = COALESCE(?, '')`,
    [args.link.id, args.personId, args.kind, args.field],
  );
  if (dup) return 0;

  await query(
    `INSERT INTO tree_link_events
      (id, link_id, from_tree_id, to_tree_id, kind, person_id, peer_person_id,
       person_name, field_name, old_value, new_value, conflict, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [
      newId(), args.link.id, args.fromTree, args.toTree, args.kind, args.personId, args.peerId,
      args.name, args.field, args.oldValue, args.newValue, args.conflict ? 1 : 0, utcNow(),
    ],
  );
  return 1;
}

export interface EventView {
  id: string;
  kind: EventKind;
  fromTreeId: string;
  fromTreeTitle: string;
  personId: string;
  peerPersonId: string | null;
  personName: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  conflict: boolean;
  status: string;
  createdAt: string;
}

export async function listEvents(
  treeId: string,
  status = 'pending',
): Promise<EventView[]> {
  const rows = await query<{
    id: string;
    kind: EventKind;
    from_tree_id: string;
    from_title: string | null;
    person_id: string;
    peer_person_id: string | null;
    person_name: string;
    field_name: string | null;
    old_value: string | null;
    new_value: string | null;
    conflict: number;
    status: string;
    created_at: string;
  }>(
    `SELECT e.id, e.kind, e.from_tree_id, t.title AS from_title, e.person_id, e.peer_person_id,
            e.person_name, e.field_name, e.old_value, e.new_value, e.conflict, e.status, e.created_at
       FROM tree_link_events e
       LEFT JOIN trees t ON t.id = e.from_tree_id
      WHERE e.to_tree_id = ? AND e.status = ?
      ORDER BY e.created_at DESC, e.person_name`,
    [treeId, status],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    fromTreeId: r.from_tree_id,
    fromTreeTitle: r.from_title ?? '',
    personId: r.person_id,
    peerPersonId: r.peer_person_id,
    personName: r.person_name,
    field: r.field_name,
    oldValue: r.old_value,
    newValue: r.new_value,
    conflict: r.conflict === 1,
    status: r.status,
    createdAt: r.created_at,
  }));
}

/**
 * 接受一条待办：把变化落到本树。
 * 只复制"这一条"，不做整树重抄。
 */
export async function acceptEvent(eventId: string, toTreeId: string): Promise<void> {
  const e = await queryOne<{
    id: string;
    link_id: string;
    from_tree_id: string;
    to_tree_id: string;
    kind: EventKind;
    person_id: string;
    peer_person_id: string | null;
    person_name: string;
    field_name: string | null;
    old_value: string | null;
    new_value: string | null;
    status: string;
  }>('SELECT * FROM tree_link_events WHERE id = ?', [eventId]);

  if (!e) throw Object.assign(new Error('待办不存在'), { code: 'NOT_FOUND', statusCode: 404 });
  if (e.to_tree_id !== toTreeId) {
    throw Object.assign(new Error('与该待办无关'), { code: 'FORBIDDEN', statusCode: 403 });
  }
  if (e.status !== 'pending') return;

  if (e.kind === 'new_person') {
    await importPerson(e.person_id, e.from_tree_id, toTreeId);
  } else if (e.kind === 'field_change' && e.peer_person_id && e.field_name) {
    if (e.field_name === 'photo') {
      await applyPhotoChange(e.person_id, e.peer_person_id, e.new_value, toTreeId);
    } else if (e.field_name === 'spouses') {
      await applySpousesChange(e.person_id, e.peer_person_id, toTreeId);
    } else {
      await applyFieldChange(e.peer_person_id, e.field_name, e.new_value, toTreeId);
    }
  } else if (e.kind === 'deletion' && e.peer_person_id) {
    // 与手动删人同一套清理：软删人物 + 分块键 + 关系边 + 配偶，并留痕
    await softDeletePerson(e.peer_person_id, null);
  } else if (e.kind === 'new_relation') {
    // 关系同步：两端都必须在本树有分身
    await syncRelation(e.person_id, e.from_tree_id, toTreeId);
  } else if (e.kind === 'remove_relation') {
    await syncRelationRemove(e.person_id, e.old_value, e.field_name, toTreeId);
  }

  await query("UPDATE tree_link_events SET status = 'accepted', acted_at = ? WHERE id = ?", [
    utcNow(), eventId,
  ]);
  await refreshTreeRoot(toTreeId);
}

export async function ignoreEvent(eventId: string, toTreeId: string): Promise<void> {
  const e = await queryOne<{ to_tree_id: string }>(
    'SELECT to_tree_id FROM tree_link_events WHERE id = ?',
    [eventId],
  );
  if (!e) throw Object.assign(new Error('待办不存在'), { code: 'NOT_FOUND', statusCode: 404 });
  if (e.to_tree_id !== toTreeId) {
    throw Object.assign(new Error('与该待办无关'), { code: 'FORBIDDEN', statusCode: 403 });
  }
  await query("UPDATE tree_link_events SET status = 'ignored', acted_at = ? WHERE id = ?", [
    utcNow(), eventId,
  ]);
}

/** 把来源树的一个人复制进目标树，并建立身份对位 */
async function importPerson(personId: string, fromTree: string, toTree: string): Promise<void> {
  const p = await queryOne<{
    id: string; origin_tree_id: string | null; name: string; birth_year: number;
    birth_month: number | null; native_place: string; gender: string; email: string | null; note: string | null;
    bio: string | null; is_alive: number; is_deleted: number; photo_key: string | null;
  }>('SELECT * FROM persons WHERE id = ?', [personId]);
  if (!p) return;
  // 来源人物已被删除：不再把逝去的记录复制过去
  if (p.is_deleted === 1) return;

  // 已导入过就只补身份
  const existing = await peerOf(personId, toTree);
  if (existing) return;

  const newIdVal = newId();
  const now = utcNow();
  const copiedPhotoKey = await copyAvatar(p.photo_key, toTree, newIdVal);
  try {
  await withTransaction(async (conn) => {
    await conn.query(
      `INSERT INTO persons
        (id, tree_id, origin_tree_id, name, birth_year, birth_month, native_place, gender, email, bio, is_alive, note, photo_key, source, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fork', 0, ?, ?)`,
      [
        newIdVal, toTree, p.origin_tree_id ?? fromTree, p.name, p.birth_year, p.birth_month,
        p.native_place, p.gender, p.email, p.bio, p.is_alive, p.note, copiedPhotoKey, now, now,
      ],
    );
    const keys = [...new Set(blockingKeys({
      id: newIdVal, treeId: toTree, name: p.name, birthYear: p.birth_year,
      birthMonth: p.birth_month ?? null, nativePlace: p.native_place, gender: p.gender as 'male' | 'female',
    }))];
    for (const k of keys) {
      await conn.query('INSERT INTO block_keys (person_id, block_key) VALUES (?, ?)', [newIdVal, k]);
    }
    // 姻亲是人物属性，不在关系边里，补人时要一起带过来
    const copiedSpouses = await copySpousesIn(conn, personId, newIdVal);

    // 身份：沿用来源人物的 identity，没有就新建一个
    const srcIdentity = await conn.query(
      'SELECT identity_id FROM identity_members WHERE person_id = ?',
      [personId],
    ) as unknown as [{ identity_id: string }[], unknown];
    let identityId = srcIdentity[0][0]?.identity_id ?? null;
    if (!identityId) {
      identityId = newId();
      await conn.query('INSERT INTO identities (id, created_at) VALUES (?, ?)', [identityId, now]);
      await conn.query(
        `INSERT INTO identity_members (person_id, identity_id, tree_id, created_at)
         VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE identity_id = VALUES(identity_id)`,
        [personId, identityId, fromTree, now],
      );
    }
    await conn.query(
      `INSERT INTO identity_members (person_id, identity_id, tree_id, created_at)
       VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE identity_id = VALUES(identity_id)`,
      [newIdVal, identityId, toTree, now],
    );

    await logChangeIn(conn, {
      treeId: toTree, personId: newIdVal, actorId: null, op: 'fork',
      newValue: `来自 ${fromTree}${copiedSpouses > 0 ? `（含 ${copiedSpouses} 位配偶）` : ''}`,
    });
  });
  } catch (e) {
    if (copiedPhotoKey) await deleteAvatar(copiedPhotoKey);
    throw e;
  }
}

/** 可同步的普通字段 → persons 列名（photo / spouses 有专门处理） */
const FIELD_COLUMN: Record<string, string> = {
  name: 'name',
  birth_year: 'birth_year',
  birth_month: 'birth_month',
  native_place: 'native_place',
  gender: 'gender',
  email: 'email',
  bio: 'bio',
  is_alive: 'is_alive',
  note: 'note',
};

/** 影响匹配分块键的字段：同步后要重建该人物的倒排索引 */
const MATCH_FIELDS = new Set(['name', 'birth_year', 'birth_month', 'native_place', 'gender']);

/** 按字段校验并转换对方传来的值；不合法直接报错，绝不把脏值写进库 */
function coerceFieldValue(field: string, raw: string | null): string | number | null {
  const v = raw === null || raw === '' ? null : raw;
  switch (field) {
    case 'name':
    case 'native_place': {
      const s = (v ?? '').trim();
      if (!s || s.length > 64) throw new AppError('INVALID_SYNC_VALUE', `「${field}」同步值不合法`, 400);
      assertStorable(s, field);
      return s;
    }
    case 'birth_year': {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1000 || n > 2200) {
        throw new AppError('INVALID_SYNC_VALUE', '出生年同步值需为 1000-2200 的整数', 400);
      }
      return n;
    }
    case 'birth_month': {
      if (v === null) return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 12) {
        throw new AppError('INVALID_SYNC_VALUE', '出生月同步值需为 1-12', 400);
      }
      return n;
    }
    case 'gender': {
      if (v !== 'male' && v !== 'female' && v !== 'unknown') {
        throw new AppError('INVALID_SYNC_VALUE', '性别同步值不合法', 400);
      }
      return v;
    }
    case 'is_alive': {
      if (v !== '0' && v !== '1') throw new AppError('INVALID_SYNC_VALUE', '在世状态同步值不合法', 400);
      return Number(v);
    }
    case 'email': {
      if (v === null) return null;
      if (v.length > 191) throw new AppError('INVALID_SYNC_VALUE', '邮箱同步值过长', 400);
      assertStorable(v, '邮箱');
      return v;
    }
    case 'bio': {
      if (v === null) return null;
      if (v.length > 2000) throw new AppError('INVALID_SYNC_VALUE', '简介同步值过长', 400);
      assertStorable(v, '简介');
      return v;
    }
    case 'note': {
      if (v !== null) assertStorable(v, '备注');
      return v;
    }
    default:
      throw new AppError('INVALID_SYNC_VALUE', `字段「${field}」不支持同步`, 400);
  }
}

async function applyFieldChange(
  peerPersonId: string,
  field: string,
  value: string | null,
  treeId: string,
): Promise<void> {
  const col = FIELD_COLUMN[field];
  if (!col) return;
  const coerced = coerceFieldValue(field, value);
  await withTransaction(async (conn) => {
    await conn.query(`UPDATE persons SET ${col} = ?, updated_at = ? WHERE id = ?`, [
      coerced, utcNow(), peerPersonId,
    ]);
    // 姓名/出生/籍贯/性别变了，匹配用的分块键必须跟着重建，否则索引与事实脱节
    if (MATCH_FIELDS.has(field)) {
      const [rows] = (await conn.query(
        'SELECT id, tree_id, name, birth_year, birth_month, native_place, gender FROM persons WHERE id = ?',
        [peerPersonId],
      )) as unknown as [Array<{
        id: string; tree_id: string; name: string; birth_year: number;
        birth_month: number | null; native_place: string; gender: string;
      }>, unknown];
      const row = rows[0];
      if (row) {
        await conn.query('DELETE FROM block_keys WHERE person_id = ?', [peerPersonId]);
        const keys = [...new Set(blockingKeys({
          id: row.id,
          treeId: row.tree_id,
          name: row.name,
          birthYear: row.birth_year,
          birthMonth: row.birth_month ?? null,
          nativePlace: row.native_place,
          gender: row.gender as 'male' | 'female',
        }))];
        for (const key of keys) {
          await conn.query('INSERT INTO block_keys (person_id, block_key) VALUES (?, ?)', [peerPersonId, key]);
        }
      }
    }
    await logChangeIn(conn, {
      treeId, personId: peerPersonId, actorId: null, op: 'update',
      field, oldValue: null, newValue: value,
    });
  });
}

/** 头像变动同步：对方有照片就复制一份过来；对方删了照片，本树分身也删 */
async function applyPhotoChange(
  sourcePersonId: string,
  peerPersonId: string,
  newValue: string | null,
  treeId: string,
): Promise<void> {
  const peer = await queryOne<{ tree_id: string; photo_key: string | null }>(
    'SELECT tree_id, photo_key FROM persons WHERE id = ? AND is_deleted = 0',
    [peerPersonId],
  );
  if (!peer) return;

  if (newValue === '无照片') {
    if (!peer.photo_key) return;
    const oldKey = peer.photo_key;
    await withTransaction(async (conn) => {
      await conn.query('UPDATE persons SET photo_key = NULL, updated_at = ? WHERE id = ?', [
        utcNow(), peerPersonId,
      ]);
      await logChangeIn(conn, {
        treeId, personId: peerPersonId, actorId: null, op: 'update',
        field: 'photo', oldValue: '有照片', newValue: '无照片',
      });
    });
    await deleteAvatar(oldKey);
    return;
  }

  const src = await queryOne<{ photo_key: string | null }>(
    'SELECT photo_key FROM persons WHERE id = ?',
    [sourcePersonId],
  );
  if (!src?.photo_key) return;
  const newKey = await copyAvatar(src.photo_key, peer.tree_id, peerPersonId);
  if (!newKey) return;
  const oldKey = peer.photo_key;
  try {
    await withTransaction(async (conn) => {
      await conn.query('UPDATE persons SET photo_key = ?, updated_at = ? WHERE id = ?', [
        newKey, utcNow(), peerPersonId,
      ]);
      await logChangeIn(conn, {
        treeId, personId: peerPersonId, actorId: null, op: 'update',
        field: 'photo', oldValue: oldKey ? '有照片' : '无照片', newValue: '有照片',
      });
    });
  } catch (err) {
    await deleteAvatar(newKey);
    throw err;
  }
  if (oldKey && oldKey !== newKey) await deleteAvatar(oldKey);
}

/** 配偶变动同步：以对方当前配偶列表为准，全量替换本树分身的配偶（接受即确认覆盖） */
async function applySpousesChange(
  sourcePersonId: string,
  peerPersonId: string,
  treeId: string,
): Promise<void> {
  const srcSpouses = await query<{
    name: string; birth_year: number | null; native_place: string | null; gender: string;
  }>(
    `SELECT s.name, s.birth_year, s.native_place, s.gender
       FROM person_spouses ps JOIN spouses s ON s.id = ps.spouse_id
      WHERE ps.person_id = ? AND ps.is_deleted = 0 AND s.is_deleted = 0
      ORDER BY ps.sort_order`,
    [sourcePersonId],
  );
  const list: SpouseInput[] = srcSpouses.map((s) => ({
    name: s.name,
    birthYear: s.birth_year,
    nativePlace: s.native_place,
    gender: s.gender as SpouseInput['gender'],
  }));
  await withTransaction(async (conn) => {
    const oldDesc = await describeSpousesIn(conn, peerPersonId);
    await replaceSpousesIn(conn, peerPersonId, list);
    const newDesc = await describeSpousesIn(conn, peerPersonId);
    if (oldDesc !== newDesc) {
      await logChangeIn(conn, {
        treeId, personId: peerPersonId, actorId: null, op: 'update',
        field: 'spouses', oldValue: oldDesc, newValue: newDesc,
      });
    }
  });
}

/**
 * 关系同步：把来源树的一条父/母关系复制到目标树，两端必须各有分身。
 * 不静默覆盖：本树已有不同的父/母、或接上会成环时，报冲突让用户先自行处理。
 */
async function syncRelation(personId: string, fromTree: string, toTree: string): Promise<void> {
  const rels = await query<{ a_id: string; b_id: string; kind: string }>(
    `SELECT a_id, b_id, kind FROM relations
      WHERE tree_id = ? AND is_deleted = 0 AND (a_id = ? OR b_id = ?)`,
    [fromTree, personId, personId],
  );
  for (const r of rels) {
    if (r.kind !== 'parent') continue;
    const a = await peerOf(r.a_id, toTree);
    const b = await peerOf(r.b_id, toTree);
    if (!a || !b || a === b) continue;

    const existingParents = await query<{ id: string; b_id: string }>(
      `SELECT id, b_id FROM relations
        WHERE tree_id = ? AND a_id = ? AND kind = 'parent' AND is_deleted = 0`,
      [toTree, a],
    );
    if (existingParents.some((p) => p.b_id === b)) continue; // 已有同一条边
    if (existingParents.length > 0) {
      throw new AppError(
        'RELATION_CONFLICT',
        '本树该人物已有不同的父/母，请先在「编辑关系」里处理后再接受这条变动',
        409,
      );
    }
    // 成环拦截：b 是 a 的后代时不能反过来当 a 的父/母
    const descendants = await collectDescendants(toTree, a);
    if (descendants.includes(b)) {
      throw new AppError('RELATION_CYCLE', '这条父/母关系会在本树形成循环，已拒绝接受', 409);
    }
    // 走正常建关系入口：校验双方在本树、去重、双方留痕（可继续沿关联传播）
    await createRelation(toTree, a, b, 'parent', null);
  }
}

/** 解除关系同步：对方删了哪条边，本树对应的那条也软删（找不到视为已删，不报错） */
async function syncRelationRemove(
  sourceAId: string,
  sourceBId: string | null,
  kind: string | null,
  toTree: string,
): Promise<void> {
  if (!sourceBId || kind !== 'parent') return;
  const a = await peerOf(sourceAId, toTree);
  const b = await peerOf(sourceBId, toTree);
  if (!a || !b) return;
  const rel = await queryOne<{ id: string }>(
    `SELECT id FROM relations
      WHERE tree_id = ? AND a_id = ? AND b_id = ? AND kind = 'parent' AND is_deleted = 0 LIMIT 1`,
    [toTree, a, b],
  );
  if (!rel) return;
  await withTransaction(async (conn) => {
    await conn.query('UPDATE relations SET is_deleted = 1 WHERE id = ?', [rel.id]);
    await logChangeIn(conn, {
      treeId: toTree, personId: a, actorId: null, op: 'relation_remove',
      field: 'parent', oldValue: b,
    });
  });
}

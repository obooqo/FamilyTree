import { blockingKeys } from '@familytree/core';
import { query, queryOne, withTransaction } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';
import { logChangeIn } from './change-log.js';
import { refreshTreeRoot } from './root-service.js';
import { copySpousesIn } from '../repos/spouses.js';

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

/** 找某人在目标树里的分身 */
async function peerOf(personId: string, toTree: string): Promise<string | null> {
  const row = await query<{ person_id: string }>(
    `SELECT m.person_id FROM identity_members m
       JOIN identity_members me ON me.identity_id = m.identity_id
      WHERE me.person_id = ? AND m.tree_id = ? LIMIT 1`,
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
    await applyFieldChange(e.peer_person_id, e.field_name, e.new_value, toTreeId);
  } else if (e.kind === 'deletion' && e.peer_person_id) {
    await withTransaction(async (conn) => {
      await conn.query('UPDATE persons SET is_deleted = 1, updated_at = ? WHERE id = ?', [
        utcNow(), e.peer_person_id,
      ]);
      await logChangeIn(conn, {
        treeId: toTreeId, personId: e.peer_person_id!, actorId: null, op: 'delete',
        oldValue: e.person_name,
      });
    });
  } else if (e.kind === 'new_relation') {
    // 关系同步：两端都必须在本树有分身
    await syncRelation(e.person_id, e.from_tree_id, toTreeId);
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
  }>('SELECT * FROM persons WHERE id = ?', [personId]);
  if (!p) return;

  // 已导入过就只补身份
  const existing = await peerOf(personId, toTree);
  if (existing) return;

  const newIdVal = newId();
  const now = utcNow();
  await withTransaction(async (conn) => {
    await conn.query(
      `INSERT INTO persons
        (id, tree_id, origin_tree_id, name, birth_year, birth_month, native_place, gender, email, note, source, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fork', 0, ?, ?)`,
      [
        newIdVal, toTree, p.origin_tree_id ?? fromTree, p.name, p.birth_year, p.birth_month,
        p.native_place, p.gender, p.email, p.note, now, now,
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
}

const FIELD_COLUMN: Record<string, string> = {
  name: 'name',
  birth_year: 'birth_year',
  birth_month: 'birth_month',
  native_place: '籍贯',
  gender: 'gender',
  email: 'email',
  note: 'note',
};

async function applyFieldChange(
  peerPersonId: string,
  field: string,
  value: string | null,
  treeId: string,
): Promise<void> {
  const col = FIELD_COLUMN[field];
  if (!col) return;
  await withTransaction(async (conn) => {
    await conn.query(`UPDATE persons SET ${col} = ?, updated_at = ? WHERE id = ?`, [
      value, utcNow(), peerPersonId,
    ]);
    await logChangeIn(conn, {
      treeId, personId: peerPersonId, actorId: null, op: 'update',
      field, oldValue: null, newValue: value,
    });
  });
}

/** 关系同步：把来源树的一条关系复制到目标树，两端必须各有分身 */
async function syncRelation(personId: string, fromTree: string, toTree: string): Promise<void> {
  const rels = await query<{ a_id: string; b_id: string; kind: string }>(
    `SELECT a_id, b_id, kind FROM relations
      WHERE tree_id = ? AND is_deleted = 0 AND (a_id = ? OR b_id = ?)`,
    [fromTree, personId, personId],
  );
  for (const r of rels) {
    const a = await peerOf(r.a_id, toTree);
    const b = await peerOf(r.b_id, toTree);
    if (!a || !b) continue;
    const dup = await queryOne<{ id: string }>(
      `SELECT id FROM relations WHERE tree_id = ? AND a_id = ? AND b_id = ? AND kind = ? AND is_deleted = 0`,
      [toTree, a, b, r.kind],
    );
    if (dup) continue;
    await query(
      `INSERT INTO relations (id, tree_id, a_id, b_id, kind, note, is_deleted)
       VALUES (?, ?, ?, ?, ?, NULL, 0)`,
      [newId(), toTree, a, b, r.kind],
    );
  }
}

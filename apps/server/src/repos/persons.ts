import { blockingKeys } from '@familytree/core';
import type { Gender, Person } from '@familytree/core';
import { assertStorable, execute, query, queryOne, withTransaction } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';
import { diffFields, logChange, logChangeIn } from '../services/change-log.js';
import {
  describeSpousesIn,
  formatSpouses,
  replaceSpousesIn,
  softDeleteSpousesIn,
  validateSpouses,
} from './spouses.js';
import type { SpouseInput } from './spouses.js';
import type { PoolConnection } from 'mysql2/promise';

export interface PersonRow {
  id: string;
  tree_id: string;
  /** 人物原始归属树；融合复制进来的人保留来源，便于界面标注 */
  origin_tree_id: string | null;
  name: string;
  birth_year: number;
  birth_month: number | null;
  /** 籍贯（祖籍/原籍，只到市） */
  native_place: string;
  gender: Gender;
  email: string | null;
  /** 详细地址（可选，仅 owner 可见） */
  address: string | null;
  /** 个人简介 */
  bio: string | null;
  /** 联系电话（可选，仅 owner 可见） */
  phone: string | null;
  /** 1 = 在世，0 = 离世 */
  is_alive: number;
  note: string | null;
  /** 头像存储键（相对 PHOTO_DIR），无照片为 null */
  photo_key: string | null;
  source: string;
  is_deleted: number;
  created_at: string;
  updated_at: string;
}

export interface PersonInput {
  name: string;
  birthYear: number;
  birthMonth?: number | null;
  /** 籍贯（祖籍/原籍，只到市） */
  nativePlace: string;
  gender: Gender;
  email?: string | null;
  address?: string | null;
  bio?: string | null;
  phone?: string | null;
  /** 默认在世 */
  alive?: boolean;
  note?: string | null;
  /** 配偶属性：姓名必填，出生年、籍贯可选；提供时全量替换 */
  spouses?: SpouseInput[];
}

/** 行转领域对象 */
export function toDomain(row: PersonRow): Person {
  return {
    id: row.id,
    treeId: row.tree_id,
    name: row.name,
    birthYear: row.birth_year,
    birthMonth: row.birth_month,
    nativePlace: row.native_place,
    gender: row.gender,
    email: row.email ?? undefined,
    address: row.address ?? undefined,
    bio: row.bio ?? undefined,
    phone: row.phone ?? undefined,
    alive: row.is_alive !== 0,
    note: row.note ?? undefined,
  };
}

/** 校验并规范化输入 */
export function validateInput(input: PersonInput): PersonInput {
  const name = (input.name ?? '').trim();
  const nativePlace = (input.nativePlace ?? '').trim();

  if (name.length === 0 || name.length > 64) {
    throw Object.assign(new Error('姓名必填且不超过 64 字'), { code: 'INVALID_NAME', statusCode: 400 });
  }
  if (nativePlace.length === 0 || nativePlace.length > 64) {
    throw Object.assign(new Error('籍贯必填且不超过 64 字'), { code: 'INVALID_NATIVE_PLACE', statusCode: 400 });
  }
  if (!Number.isInteger(input.birthYear) || input.birthYear < 1000 || input.birthYear > 2200) {
    throw Object.assign(new Error('出生年需为 1000-2200 之间的整数'), {
      code: 'INVALID_BIRTH_YEAR',
      statusCode: 400,
    });
  }
  if (
    input.birthMonth !== undefined &&
    input.birthMonth !== null &&
    (!Number.isInteger(input.birthMonth) || input.birthMonth < 1 || input.birthMonth > 12)
  ) {
    throw Object.assign(new Error('出生月需为 1-12'), { code: 'INVALID_BIRTH_MONTH', statusCode: 400 });
  }
  if (!['male', 'female', 'unknown'].includes(input.gender)) {
    throw Object.assign(new Error('性别取值非法'), { code: 'INVALID_GENDER', statusCode: 400 });
  }

  // 老库仅支持 3 字节 utf8，提前拦截 4 字节字符，避免静默丢字
  assertStorable(name, '姓名');
  assertStorable(nativePlace, '籍贯');
  if (input.note) assertStorable(input.note, '备注');
  if (input.email) assertStorable(input.email, '邮箱');
  if (input.address) assertStorable(input.address, '详细地址');
  if (input.phone) assertStorable(input.phone, '联系电话');
  if (input.bio) assertStorable(input.bio, '个人简介');

  const address = (input.address ?? '').trim() || null;
  const phone = (input.phone ?? '').trim() || null;
  const bio = (input.bio ?? '').trim() || null;

  if (address && address.length > 191) {
    throw Object.assign(new Error('详细地址不超过 191 字'), {
      code: 'INVALID_ADDRESS',
      statusCode: 400,
    });
  }
  if (phone && phone.length > 32) {
    throw Object.assign(new Error('联系电话不超过 32 字'), {
      code: 'INVALID_PHONE',
      statusCode: 400,
    });
  }
  if (bio && bio.length > 2000) {
    throw Object.assign(new Error('个人简介不超过 2000 字'), {
      code: 'INVALID_BIO',
      statusCode: 400,
    });
  }

  return {
    ...input,
    name,
    nativePlace,
    address,
    phone,
    bio,
    alive: input.alive === undefined ? true : input.alive,
  };
}

/** 写入分块倒排键（同事务内调用） */
async function writeBlockKeys(
  conn: PoolConnection,
  person: Person,
): Promise<void> {
  await conn.query('DELETE FROM block_keys WHERE person_id = ?', [person.id]);
  const keys = [...new Set(blockingKeys(person))];
  for (const key of keys) {
    await conn.query('INSERT INTO block_keys (person_id, block_key) VALUES (?, ?)', [
      person.id,
      key,
    ]);
  }
}

/** 新建人物并同步分块键 */
export async function createPerson(
  treeId: string,
  rawInput: PersonInput,
  actorId?: string | null,
): Promise<Person> {
  const input = validateInput(rawInput);
  const spouses = validateSpouses(rawInput.spouses);
  const id = newId();
  const now = utcNow();

  const person: Person = {
    id,
    treeId,
    name: input.name,
    birthYear: input.birthYear,
    birthMonth: input.birthMonth ?? null,
    nativePlace: input.nativePlace,
    gender: input.gender,
    email: input.email ?? undefined,
    address: input.address ?? undefined,
    bio: input.bio ?? undefined,
    phone: input.phone ?? undefined,
    alive: input.alive !== false,
    note: input.note ?? undefined,
  };

  await withTransaction(async (conn) => {
    await conn.query(
      `INSERT INTO persons
        (id, tree_id, name, birth_year, birth_month, native_place, gender, email, address, bio, phone, is_alive, note, source, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', 0, ?, ?)`,
      [
        id,
        treeId,
        person.name,
        person.birthYear,
        person.birthMonth,
        person.nativePlace,
        person.gender,
        person.email ?? null,
        person.address ?? null,
        person.bio ?? null,
        person.phone ?? null,
        person.alive ? 1 : 0,
        person.note ?? null,
        now,
        now,
      ],
    );
    await writeBlockKeys(conn, person);
    await replaceSpousesIn(conn, id, spouses);
    if (spouses.length > 0) {
      // 姻亲不是人物，不在 persons 里，所以要单独留一条记录
      await logChangeIn(conn, {
        treeId,
        personId: id,
        actorId: actorId ?? null,
        op: 'create',
        field: 'spouses',
        oldValue: null,
        newValue: formatSpouses(spouses),
      });
    }
  });

  await logChange({
    treeId,
    personId: id,
    actorId: actorId ?? null,
    op: 'create',
    newValue: person.name,
  });

  return person;
}

/** 更新人物并重建分块键 */
export async function updatePerson(
  personId: string,
  rawInput: PersonInput,
  actorId?: string | null,
): Promise<Person> {
  const input = validateInput(rawInput);
  const spouses = rawInput.spouses === undefined ? undefined : validateSpouses(rawInput.spouses);
  const existing = await findPersonRow(personId);
  if (!existing) {
    throw Object.assign(new Error('人物不存在'), { code: 'NOT_FOUND', statusCode: 404 });
  }

  const person: Person = {
    id: personId,
    treeId: existing.tree_id,
    name: input.name,
    birthYear: input.birthYear,
    birthMonth: input.birthMonth ?? null,
    nativePlace: input.nativePlace,
    gender: input.gender,
    email: input.email ?? undefined,
    address: input.address ?? undefined,
    bio: input.bio ?? undefined,
    phone: input.phone ?? undefined,
    alive: input.alive !== false,
    note: input.note ?? undefined,
  };

  await withTransaction(async (conn) => {
    await conn.query(
      `UPDATE persons SET name = ?, birth_year = ?, birth_month = ?, native_place = ?, gender = ?,
        email = ?, address = ?, bio = ?, phone = ?, is_alive = ?, note = ?, updated_at = ?
       WHERE id = ?`,
      [
        person.name,
        person.birthYear,
        person.birthMonth,
        person.nativePlace,
        person.gender,
        person.email ?? null,
        person.address ?? null,
        person.bio ?? null,
        person.phone ?? null,
        person.alive ? 1 : 0,
        person.note ?? null,
        utcNow(),
        personId,
      ],
    );
    await writeBlockKeys(conn, person);
    if (spouses !== undefined) {
      const oldSpouses = await describeSpousesIn(conn, personId);
      await replaceSpousesIn(conn, personId, spouses);
      const newSpouses = formatSpouses(spouses);
      if (oldSpouses !== newSpouses) {
        await logChangeIn(conn, {
          treeId: existing.tree_id,
          personId,
          actorId: actorId ?? null,
          op: 'update',
          field: 'spouses',
          oldValue: oldSpouses,
          newValue: newSpouses,
        });
      }
    }

    // 逐字段留痕：谁把哪个字段从什么改成了什么
    const changes = diffFields(
      {
        name: existing.name,
        birth_year: existing.birth_year,
        birth_month: existing.birth_month,
        native_place: existing.native_place,
        gender: existing.gender,
        email: existing.email,
        address: existing.address,
        bio: existing.bio,
        phone: existing.phone,
        is_alive: existing.is_alive,
        note: existing.note,
      },
      {
        name: person.name,
        birth_year: person.birthYear,
        birth_month: person.birthMonth,
        native_place: person.nativePlace,
        gender: person.gender,
        email: person.email ?? null,
        address: person.address ?? null,
        bio: person.bio ?? null,
        phone: person.phone ?? null,
        is_alive: person.alive ? 1 : 0,
        note: person.note ?? null,
      },
    );
    for (const c of changes) {
      await logChangeIn(conn, {
        treeId: existing.tree_id,
        personId,
        actorId: actorId ?? null,
        op: 'update',
        field: c.field,
        oldValue: c.oldValue,
        newValue: c.newValue,
      });
    }
  });

  return person;
}

/** 更新头像存储键（只改 photo_key，不动其它字段/分块键） */
export async function updatePersonPhotoKey(personId: string, photoKey: string | null): Promise<void> {
  await execute('UPDATE persons SET photo_key = ?, updated_at = ? WHERE id = ?', [
    photoKey,
    utcNow(),
    personId,
  ]);
}

/** 软删除人物及其相关关系 */
export async function softDeletePerson(
  personId: string,
  actorId?: string | null,
): Promise<void> {
  const now = utcNow();
  const existing = await findPersonRow(personId);
  await withTransaction(async (conn) => {
    await conn.query('UPDATE persons SET is_deleted = 1, updated_at = ? WHERE id = ?', [
      now,
      personId,
    ]);
    await conn.query('DELETE FROM block_keys WHERE person_id = ?', [personId]);
    await conn.query(
      'UPDATE relations SET is_deleted = 1 WHERE a_id = ? OR b_id = ?',
      [personId, personId],
    );
    const hadSpouses = await describeSpousesIn(conn, personId);
    await softDeleteSpousesIn(conn, personId);
    if (existing && hadSpouses) {
      await logChangeIn(conn, {
        treeId: existing.tree_id,
        personId,
        actorId: actorId ?? null,
        op: 'delete',
        field: 'spouses',
        oldValue: hadSpouses,
        newValue: null,
      });
    }
    if (existing) {
      await logChangeIn(conn, {
        treeId: existing.tree_id,
        personId,
        actorId: actorId ?? null,
        op: 'delete',
        oldValue: existing.name,
      });
    }
  });
}

export async function findPersonRow(personId: string): Promise<PersonRow | null> {
  return queryOne<PersonRow>(
    'SELECT * FROM persons WHERE id = ? AND is_deleted = 0',
    [personId],
  );
}

/**
 * 本树内某人的全部后代（沿 父→子 边走，广度优先，不含本人）。
 * 用于"连这一支一起删"：删中间节点时把下面整条支一起带走。
 */
export async function collectDescendants(treeId: string, personId: string): Promise<string[]> {
  const rows = await query<{ a_id: string; b_id: string; kind: string }>(
    `SELECT a_id, b_id, kind FROM relations
      WHERE tree_id = ? AND is_deleted = 0 AND kind IN ('parent', 'child')`,
    [treeId],
  );

  const childrenOf = new Map<string, string[]>();
  const push = (k: string, v: string): void => {
    const arr = childrenOf.get(k);
    if (arr) {
      if (!arr.includes(v)) arr.push(v);
    } else {
      childrenOf.set(k, [v]);
    }
  };
  for (const r of rows) {
    // parent: a 的父/母是 b；child: a 的子/女是 b
    if (r.kind === 'parent') push(r.b_id, r.a_id);
    else push(r.a_id, r.b_id);
  }

  const out: string[] = [];
  const seen = new Set<string>([personId]);
  const queue = [...(childrenOf.get(personId) ?? [])];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    for (const child of childrenOf.get(id) ?? []) queue.push(child);
  }
  return out;
}

export async function listByTree(treeId: string): Promise<PersonRow[]> {
  return query<PersonRow>(
    'SELECT * FROM persons WHERE tree_id = ? AND is_deleted = 0 ORDER BY birth_year ASC',
    [treeId],
  );
}

export async function listAll(): Promise<PersonRow[]> {
  return query<PersonRow>('SELECT * FROM persons WHERE is_deleted = 0');
}

/** 全量重建分块索引（修复用） */
export async function rebuildAllBlockKeys(): Promise<number> {
  const rows = await listAll();
  await withTransaction(async (conn) => {
    await conn.query('DELETE FROM block_keys');
    for (const row of rows) {
      const person = toDomain(row);
      const keys = [...new Set(blockingKeys(person))];
      for (const key of keys) {
        await conn.query('INSERT INTO block_keys (person_id, block_key) VALUES (?, ?)', [
          person.id,
          key,
        ]);
      }
    }
  });
  return rows.length;
}

/** 按分块键查找候选人物 id（倒排索引查询） */
export async function findPersonIdsByBlockKeys(keys: string[]): Promise<string[]> {
  if (keys.length === 0) return [];
  const placeholders = keys.map(() => '?').join(',');
  const rows = await query<{ person_id: string }>(
    `SELECT DISTINCT person_id FROM block_keys WHERE block_key IN (${placeholders})`,
    keys,
  );
  return rows.map((r) => r.person_id);
}

export { execute };

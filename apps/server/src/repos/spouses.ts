import { assertStorable, query, withTransaction } from '../db/pool.js';
import type { PoolConnection } from 'mysql2/promise';
import { newId, utcNow } from '../lib/crypto.js';

/** 配偶性别，与人物性别取值一致 */
export type SpouseGender = 'male' | 'female' | 'unknown';

/** 配偶属性：姓名必填，出生年、籍贯可选，性别默认 unknown */
export interface SpouseInput {
  name: string;
  birthYear?: number | null;
  nativePlace?: string | null;
  gender?: SpouseGender;
}

export interface SpouseRow {
  /** 配偶实体 id */
  id: string;
  /** 属于哪个人物 */
  personId: string;
  name: string;
  birthYear: number | null;
  nativePlace: string | null;
  gender: SpouseGender;
  sortOrder: number;
}

/** 校验并规范化配偶列表：空行跳过，姓名必填 */
export function validateSpouses(input?: SpouseInput[]): SpouseInput[] {
  const out: SpouseInput[] = [];
  for (const raw of input ?? []) {
    const name = (raw.name ?? '').trim();
    if (!name) continue;
    if (name.length > 64) {
      throw Object.assign(new Error('配偶姓名不超过 64 字'), {
        code: 'INVALID_SPOUSE_NAME',
        statusCode: 400,
      });
    }
    assertStorable(name, '配偶姓名');

    const birthYear = raw.birthYear ?? null;
    if (birthYear !== null && (!Number.isInteger(birthYear) || birthYear < 1000 || birthYear > 2200)) {
      throw Object.assign(new Error('配偶出生年需为 1000-2200 之间的整数'), {
        code: 'INVALID_SPOUSE_BIRTH_YEAR',
        statusCode: 400,
      });
    }

    const nativePlace = (raw.nativePlace ?? '').trim() || null;
    if (nativePlace && nativePlace.length > 64) {
      throw Object.assign(new Error('配偶籍贯不超过 64 字'), {
        code: 'INVALID_SPOUSE_NATIVE_PLACE',
        statusCode: 400,
      });
    }
    if (nativePlace) assertStorable(nativePlace, '配偶籍贯');

    const gender: SpouseGender = raw.gender ?? 'unknown';
    if (gender !== 'male' && gender !== 'female' && gender !== 'unknown') {
      throw Object.assign(new Error('配偶性别只能为 male / female / unknown'), {
        code: 'INVALID_SPOUSE_GENDER',
        statusCode: 400,
      });
    }

    out.push({ name, birthYear, nativePlace, gender });
  }
  return out;
}

/** 树内全部配偶（用于人物列表一次性附带，避免 N+1 查询） */
export async function listSpousesByTree(treeId: string): Promise<SpouseRow[]> {
  return query<SpouseRow>(
    `SELECT s.id, ps.person_id AS personId, s.name, s.birth_year AS birthYear,
            s.native_place AS nativePlace, s.gender AS gender, ps.sort_order AS sortOrder
       FROM person_spouses ps
       JOIN spouses s ON s.id = ps.spouse_id
       JOIN persons p ON p.id = ps.person_id
      WHERE p.tree_id = ? AND ps.is_deleted = 0 AND s.is_deleted = 0
      ORDER BY ps.person_id, ps.sort_order`,
    [treeId],
  );
}

/** 全量替换某人的配偶（事务内）：软删旧的，按顺序写入新的 */
export async function replaceSpousesIn(
  conn: PoolConnection,
  personId: string,
  spouses: SpouseInput[],
): Promise<void> {
  const now = utcNow();

  // 软删旧的关系与配偶实体
  const [oldRows] = (await conn.query(
    `SELECT spouse_id FROM person_spouses WHERE person_id = ? AND is_deleted = 0`,
    [personId],
  )) as unknown as [{ spouse_id: string }[], unknown];
  await conn.query(
    `UPDATE person_spouses SET is_deleted = 1, updated_at = ? WHERE person_id = ? AND is_deleted = 0`,
    [now, personId],
  );
  for (const r of oldRows) {
    await conn.query(`UPDATE spouses SET is_deleted = 1, updated_at = ? WHERE id = ?`, [
      now,
      r.spouse_id,
    ]);
  }

  // 写入新的
  for (let i = 0; i < spouses.length; i += 1) {
    const s = spouses[i]!;
    const spouseId = newId();
    await conn.query(
      `INSERT INTO spouses (id, name, birth_year, native_place, gender, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      [spouseId, s.name, s.birthYear ?? null, s.nativePlace ?? null, s.gender ?? 'unknown', now, now],
    );
    await conn.query(
      `INSERT INTO person_spouses (id, person_id, spouse_id, sort_order, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      [newId(), personId, spouseId, i, now, now],
    );
  }
}

/** 把一个人的配偶属性整体复制给另一个人（事务内），返回复制的条数 */
export async function copySpousesIn(
  conn: PoolConnection,
  fromPersonId: string,
  toPersonId: string,
): Promise<number> {
  if (fromPersonId === toPersonId) return 0;
  const now = utcNow();
  const [rows] = (await conn.query(
    `SELECT s.name, s.birth_year AS birth_year, s.native_place AS native_place,
            s.gender AS gender, ps.sort_order AS sort_order
       FROM person_spouses ps
       JOIN spouses s ON s.id = ps.spouse_id
      WHERE ps.person_id = ? AND ps.is_deleted = 0 AND s.is_deleted = 0
      ORDER BY ps.sort_order`,
    [fromPersonId],
  )) as unknown as [
    {
      name: string;
      birth_year: number | null;
      native_place: string | null;
      gender: SpouseGender;
      sort_order: number;
    }[],
    unknown,
  ];

  for (const r of rows) {
    const spouseId = newId();
    await conn.query(
      `INSERT INTO spouses (id, name, birth_year, native_place, gender, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      [spouseId, r.name, r.birth_year, r.native_place, r.gender, now, now],
    );
    await conn.query(
      `INSERT INTO person_spouses (id, person_id, spouse_id, sort_order, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      [newId(), toPersonId, spouseId, r.sort_order, now, now],
    );
  }
  return rows.length;
}

/** 某人当前有效配偶条数（事务内） */
export async function countSpousesIn(conn: PoolConnection, personId: string): Promise<number> {
  const [rows] = (await conn.query(
    `SELECT COUNT(*) AS n FROM person_spouses WHERE person_id = ? AND is_deleted = 0`,
    [personId],
  )) as unknown as [{ n: number }[], unknown];
  return Number(rows[0]?.n ?? 0);
}

/** 配偶摘要文本，用于变更留痕；无配偶返回 null */
export async function describeSpousesIn(
  conn: PoolConnection,
  personId: string,
): Promise<string | null> {
  const [rows] = (await conn.query(
    `SELECT s.name, s.birth_year FROM person_spouses ps
       JOIN spouses s ON s.id = ps.spouse_id
      WHERE ps.person_id = ? AND ps.is_deleted = 0 AND s.is_deleted = 0
      ORDER BY ps.sort_order`,
    [personId],
  )) as unknown as [{ name: string; birth_year: number | null }[], unknown];
  return formatSpouses(rows);
}

/** 把待写入的配偶列表格式化成同样的摘要文本 */
export function formatSpouses(
  rows: readonly { name: string; birth_year?: number | null; birthYear?: number | null }[],
): string | null {
  if (rows.length === 0) return null;
  return rows
    .map((r) => {
      const year = r.birth_year ?? r.birthYear ?? null;
      return year ? `${r.name}（${year}）` : r.name;
    })
    .join('、');
}

/** 删除人物时连带软删其配偶（事务内） */
export async function softDeleteSpousesIn(conn: PoolConnection, personId: string): Promise<void> {
  const now = utcNow();
  const [oldRows] = (await conn.query(
    `SELECT spouse_id FROM person_spouses WHERE person_id = ? AND is_deleted = 0`,
    [personId],
  )) as unknown as [{ spouse_id: string }[], unknown];
  await conn.query(
    `UPDATE person_spouses SET is_deleted = 1, updated_at = ? WHERE person_id = ? AND is_deleted = 0`,
    [now, personId],
  );
  for (const r of oldRows) {
    await conn.query(`UPDATE spouses SET is_deleted = 1, updated_at = ? WHERE id = ?`, [
      now,
      r.spouse_id,
    ]);
  }
}

/** 全量替换某人的配偶（独立事务，供单独调用） */
export async function replaceSpouses(personId: string, spouses: SpouseInput[]): Promise<void> {
  await withTransaction(async (conn) => {
    await replaceSpousesIn(conn, personId, spouses);
  });
}

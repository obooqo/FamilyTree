import { execute, query, withTransaction } from '../src/db/pool.js';
import { newId, utcNow } from '../src/lib/crypto.js';

/**
 * 配偶重构迁移（一次性）：
 * 把旧模型「独立 person + kind='spouse' 关系边」迁移成
 * 「spouses 表 + person_spouses 关系表」的属性模型。
 *
 * 方向判断：有父辈的一方是本族血脉（owner），无父辈的一方是姻亲（配偶）。
 * 双方都无父辈（夫妻共同立谱）取男性为 owner，再退回出生年早者。
 *
 * 用法：
 *   tsx scripts/migrate-spouses.ts --dry-run   只打印计划，不改数据
 *   tsx scripts/migrate-spouses.ts             执行迁移
 */

const DRY_RUN = process.argv.includes('--dry-run');

// 1. 建表（幂等，dry-run 也执行，不影响数据）
await execute(`
  CREATE TABLE IF NOT EXISTS spouses (
    id           CHAR(36)    NOT NULL,
    name         VARCHAR(64) NOT NULL,
    birth_year   SMALLINT    NULL,
    native_place VARCHAR(64) NULL,
    is_deleted   TINYINT(1)  NOT NULL DEFAULT 0,
    created_at   DATETIME    NOT NULL,
    updated_at   DATETIME    NOT NULL,
    PRIMARY KEY (id),
    KEY idx_spouses_name (name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8
`);
await execute(`
  CREATE TABLE IF NOT EXISTS person_spouses (
    id         CHAR(36)   NOT NULL,
    person_id  CHAR(36)   NOT NULL,
    spouse_id  CHAR(36)   NOT NULL,
    sort_order INT        NOT NULL DEFAULT 0,
    is_deleted TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME   NOT NULL,
    updated_at DATETIME   NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_person_spouse (person_id, spouse_id),
    KEY idx_person_spouses_person (person_id),
    KEY idx_person_spouses_spouse (spouse_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8
`);

interface PersonSide {
  id: string;
  name: string;
  year: number;
  gender: string;
  place: string;
}

interface SpouseRel {
  id: string;
  tree: string;
  aid: string;
  aname: string;
  ayear: number;
  agender: string;
  aplace: string;
  bid: string;
  bname: string;
  byear: number;
  bgender: string;
  bplace: string;
}

const spouseRels = await query<SpouseRel>(
  `SELECT r.id, r.tree_id AS tree,
          r.a_id AS aid, pa.name AS aname, pa.birth_year AS ayear, pa.gender AS agender, pa.native_place AS aplace,
          r.b_id AS bid, pb.name AS bname, pb.birth_year AS byear, pb.gender AS bgender, pb.native_place AS bplace
     FROM relations r
     JOIN persons pa ON pa.id = r.a_id
     JOIN persons pb ON pb.id = r.b_id
    WHERE r.kind = 'spouse' AND r.is_deleted = 0
    ORDER BY r.tree_id, r.id`);

const parentRows = await query<{ a_id: string }>(
  `SELECT DISTINCT a_id FROM relations WHERE kind = 'parent' AND is_deleted = 0`,
);
const hasParent = new Set(parentRows.map((r) => r.a_id));

interface Pair {
  relId: string;
  tree: string;
  owner: PersonSide;
  spouse: PersonSide;
}

const pairs: Pair[] = [];
const skipped: string[] = [];
const spousePersonIds = new Set<string>();

for (const r of spouseRels) {
  const a: PersonSide = { id: r.aid, name: r.aname, year: r.ayear, gender: r.agender, place: r.aplace };
  const b: PersonSide = { id: r.bid, name: r.bname, year: r.byear, gender: r.bgender, place: r.bplace };
  const aHas = hasParent.has(a.id);
  const bHas = hasParent.has(b.id);

  let owner: PersonSide;
  let spouse: PersonSide;
  if (aHas && !bHas) {
    owner = a;
    spouse = b;
  } else if (bHas && !aHas) {
    owner = b;
    spouse = a;
  } else if (!aHas && !bHas) {
    if (a.gender === 'male' && b.gender !== 'male') {
      owner = a;
      spouse = b;
    } else if (b.gender === 'male' && a.gender !== 'male') {
      owner = b;
      spouse = a;
    } else {
      const first = a.year <= b.year ? a : b;
      owner = first;
      spouse = first === a ? b : a;
    }
  } else {
    skipped.push(`${r.tree.slice(0, 8)}: ${a.name}<->${b.name}（双方都有父辈，跳过）`);
    continue;
  }

  if (spousePersonIds.has(spouse.id)) {
    skipped.push(`${r.tree.slice(0, 8)}: ${a.name}<->${b.name}（配偶 ${spouse.name} 已迁移，跳过）`);
    continue;
  }
  spousePersonIds.add(spouse.id);
  pairs.push({ relId: r.id, tree: r.tree, owner, spouse });
}

// 每位 owner 的配偶按出生年升序编号
pairs.sort((x, y) => x.owner.id.localeCompare(y.owner.id) || x.spouse.year - y.spouse.year);

if (DRY_RUN) {
  console.log('=== DRY RUN：共迁移', pairs.length, '对配偶 ===');
  for (const p of pairs) {
    console.log(
      `${p.tree.slice(0, 8)} | ${p.owner.name} ← 配偶 ${p.spouse.name}(${p.spouse.year},${p.spouse.place})`,
    );
  }
  if (skipped.length > 0) {
    console.log('=== 跳过 ===');
    for (const s of skipped) console.log(s);
  }
  process.exit(0);
}

// 执行迁移
await withTransaction(async (conn) => {
  const orderOf = new Map<string, number>();
  for (const p of pairs) {
    const order = orderOf.get(p.owner.id) ?? 0;
    orderOf.set(p.owner.id, order + 1);

    const spouseId = newId();
    const now = utcNow();
    await conn.query(
      `INSERT INTO spouses (id, name, birth_year, native_place, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      [spouseId, p.spouse.name, p.spouse.year, p.spouse.place, now, now],
    );
    await conn.query(
      `INSERT INTO person_spouses (id, person_id, spouse_id, sort_order, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      [newId(), p.owner.id, spouseId, order, now, now],
    );
  }

  // 清理旧数据
  for (const pid of spousePersonIds) {
    await conn.query(`UPDATE persons SET is_deleted = 1 WHERE id = ?`, [pid]);
    // 配偶不再作为独立人物，删掉它相关的分块、分量、候选
    await conn.query(`DELETE FROM block_keys WHERE person_id = ?`, [pid]);
    await conn.query(`DELETE FROM components WHERE person_id = ?`, [pid]);
    await conn.query(`DELETE FROM candidates WHERE person_a_id = ? OR person_b_id = ?`, [pid, pid]);
    // 若有人把这位配偶当父/母（历史两位父母），软删这些 parent 边
    await conn.query(`UPDATE relations SET is_deleted = 1 WHERE kind = 'parent' AND b_id = ? AND is_deleted = 0`, [pid]);
  }
  for (const p of pairs) {
    await conn.query(`UPDATE relations SET is_deleted = 1 WHERE id = ?`, [p.relId]);
  }
});

console.log('迁移完成：', pairs.length, '对配偶');
const remainSpouse = await query<{ n: number }>(
  `SELECT COUNT(*) AS n FROM relations WHERE kind = 'spouse' AND is_deleted = 0`,
);
const remainSpousePerson = await query<{ n: number }>(
  `SELECT COUNT(*) AS n FROM persons WHERE is_deleted = 0 AND id IN (${[...spousePersonIds].map(() => '?').join(',') || "''"})`,
  [...spousePersonIds],
);
const spouseRows = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM spouses WHERE is_deleted = 0`);
const linkRows = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM person_spouses WHERE is_deleted = 0`);
console.log('剩余有效 spouse 关系:', remainSpouse[0]?.n);
console.log('迁移前配偶 person 仍有效:', remainSpousePerson[0]?.n);
console.log('spouses 记录:', spouseRows[0]?.n, '| person_spouses 记录:', linkRows[0]?.n);
process.exit(0);

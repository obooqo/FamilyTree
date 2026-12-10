import { execute, query } from '../src/db/pool.js';

/**
 * 给 spouses 表补 gender 列，并按 owner 维度从迁移前软删的旧配偶 person 精确回填性别。
 *
 * 用法：
 *   tsx scripts/add-spouse-gender.ts --dry-run   只打印匹配计划，不改数据
 *   tsx scripts/add-spouse-gender.ts             执行 ALTER + 回填
 */

const DRY_RUN = process.argv.includes('--dry-run');

// 1. 幂等加列
const cols = await query<{ Field: string }>(`SHOW COLUMNS FROM spouses LIKE 'gender'`);
if (cols.length === 0) {
  if (!DRY_RUN) {
    await execute(
      `ALTER TABLE spouses ADD COLUMN gender VARCHAR(16) NOT NULL DEFAULT 'unknown' AFTER native_place`,
    );
  }
  console.log('计划：spouses 新增列 gender');
} else {
  console.log('spouses.gender 已存在，跳过 ALTER');
}

// 2. 逐 owner 精确回填：旧配偶 = 软删 spouse 边另一端 + 已软删 person
const owners = await query<{ person_id: string }>(
  `SELECT DISTINCT person_id FROM person_spouses WHERE is_deleted = 0`,
);

let matched = 0;
let stillUnknown = 0;
const ambiguousList: string[] = [];

for (const { person_id } of owners) {
  const newSpouses = await query<{ id: string; name: string; birth_year: number | null }>(
    `SELECT s.id, s.name, s.birth_year
       FROM person_spouses ps
       JOIN spouses s ON s.id = ps.spouse_id AND s.is_deleted = 0
      WHERE ps.person_id = ? AND ps.is_deleted = 0
      ORDER BY ps.sort_order`,
    [person_id],
  );

  const oldSpouses = await query<{
    id: string;
    name: string;
    birth_year: number | null;
    gender: string;
  }>(
    `SELECT DISTINCT p.id, p.name, p.birth_year, p.gender
       FROM relations r
       JOIN persons p ON p.id = CASE WHEN r.a_id = ? THEN r.b_id ELSE r.a_id END
      WHERE r.kind = 'spouse'
        AND (r.a_id = ? OR r.b_id = ?)
        AND p.is_deleted = 1
      ORDER BY p.birth_year, p.name`,
    [person_id, person_id, person_id],
  );

  for (const ns of newSpouses) {
    const cands = oldSpouses.filter((o) => o.name === ns.name && o.birth_year === ns.birth_year);
    if (cands.length === 0) {
      stillUnknown++;
      console.log(`[无匹配] ${ns.name}(${ns.birth_year})`);
      continue;
    }
    const genders = new Set(cands.map((c) => c.gender));
    if (genders.size > 1) {
      ambiguousList.push(`${ns.name}(${ns.birth_year}) 匹配 ${cands.map((c) => c.gender).join('/')}`);
      continue;
    }
    const gender = [...genders][0]!;
    if (!DRY_RUN) {
      await execute(`UPDATE spouses SET gender = ? WHERE id = ?`, [gender, ns.id]);
    }
    matched++;
  }
}

console.log(`回填完成：成功 ${matched}，仍无匹配 ${stillUnknown}，性别歧义 ${ambiguousList.length}`);
for (const a of ambiguousList) console.log(`[歧义] ${a}`);

if (DRY_RUN) {
  process.exit(0);
}

const stat = await query<{ gender: string; n: number }>(
  `SELECT gender, COUNT(*) AS n FROM spouses WHERE is_deleted = 0 GROUP BY gender ORDER BY gender`,
);
console.log('回填后 spouses 性别分布:', JSON.stringify(stat));
process.exit(0);

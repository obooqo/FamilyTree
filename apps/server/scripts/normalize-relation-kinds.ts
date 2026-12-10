import { query, withTransaction } from '../src/db/pool.js';

/**
 * 把老写法「a 的子/女是 b」折成「b 的父/母是 a」，让 relations 里只剩
 * parent / spouse 两种语义（子女关系一律由 parent 反查）。
 * 语义等价，逐条判断：已有同义 parent 的就只软删冗余那条。
 */
const rows = await query<{ id: string; tree_id: string; a_id: string; b_id: string }>(
  "SELECT id, tree_id, a_id, b_id FROM relations WHERE kind = 'child' AND is_deleted = 0",
);

const nameOf = async (id: string): Promise<string> => {
  const r = await query<{ name: string }>('SELECT name FROM persons WHERE id = ?', [id]);
  return r[0]?.name ?? id;
};

console.log(`待规范化 child 关系 ${rows.length} 条`);

let merged = 0;
let flipped = 0;

for (const r of rows) {
  const dup = await query<{ id: string }>(
    `SELECT id FROM relations
     WHERE kind = 'parent' AND is_deleted = 0 AND a_id = ? AND b_id = ? LIMIT 1`,
    [r.b_id, r.a_id],
  );
  const a = await nameOf(r.a_id);
  const b = await nameOf(r.b_id);

  if (dup.length > 0) {
    await withTransaction(async (conn) => {
      await conn.query('UPDATE relations SET is_deleted = 1 WHERE id = ?', [r.id]);
    });
    console.log(`  合并冗余：${a} 的子/女是 ${b} → 已有「${b} 的父/母是 ${a}」`);
    merged += 1;
  } else {
    await withTransaction(async (conn) => {
      await conn.query(
        "UPDATE relations SET a_id = ?, b_id = ?, kind = 'parent' WHERE id = ?",
        [r.b_id, r.a_id, r.id],
      );
    });
    console.log(`  改写方向：${a} 的子/女是 ${b} → ${b} 的父/母是 ${a}`);
    flipped += 1;
  }
}

const stat = await query<{ kind: string; n: number }>(
  'SELECT kind, COUNT(*) AS n FROM relations WHERE is_deleted = 0 GROUP BY kind',
);
console.log(`完成：合并 ${merged} 条、改写 ${flipped} 条`);
console.log('现在全库按 kind 统计：', stat.map((s) => `${s.kind}=${s.n}`).join('  '));
process.exit(0);

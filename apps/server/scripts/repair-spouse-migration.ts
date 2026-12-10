import { execute, query, withTransaction } from '../src/db/pool.js';
import { newId, utcNow } from '../src/lib/crypto.js';
import { refreshTreeRoot } from '../src/services/root-service.js';

/**
 * 修复配偶迁移造成的「父子链断裂」（一次性，可重跑）。
 *
 * 背景：迁移把配偶人物软删，并把它当「父/母」的 parent 边一起软删。
 * 于是「父母只录了一位、且录的是母亲 / 入赘一方」的孩子失去唯一父辈，
 * 在图上散成支头。这里把这些孩子改挂到配偶的另一半（本族血脉一方）。
 *
 * 用法：
 *   tsx scripts/repair-spouse-migration.ts --dry-run
 *   tsx scripts/repair-spouse-migration.ts
 */

const DRY_RUN = process.argv.includes('--dry-run');

interface Fix {
  treeId: string;
  treeTitle: string;
  childId: string;
  childName: string;
  oldParentName: string;
  newParentId: string;
  newParentName: string;
}

async function plan(): Promise<{ fixes: Fix[]; skipped: string[] }> {
  const spousePairs = await query<{
    tree_id: string;
    a_id: string;
    b_id: string;
    a_name: string;
    a_del: number;
    b_name: string;
    b_del: number;
  }>(
    `SELECT r.tree_id, r.a_id, r.b_id,
            pa.name AS a_name, pa.is_deleted AS a_del,
            pb.name AS b_name, pb.is_deleted AS b_del
       FROM relations r
       JOIN persons pa ON pa.id = r.a_id
       JOIN persons pb ON pb.id = r.b_id
      WHERE r.kind = 'spouse' AND r.is_deleted = 1`,
  );

  const ownerOf = new Map<string, { id: string; name: string }>();
  const spouseNameOf = new Map<string, string>();
  for (const p of spousePairs) {
    if (p.b_del === 1 && p.a_del === 0) {
      ownerOf.set(p.b_id, { id: p.a_id, name: p.a_name });
      spouseNameOf.set(p.b_id, p.b_name);
    } else if (p.a_del === 1 && p.b_del === 0) {
      ownerOf.set(p.a_id, { id: p.b_id, name: p.b_name });
      spouseNameOf.set(p.a_id, p.a_name);
    }
  }

  const broken = await query<{
    tree_id: string;
    child_id: string;
    child_name: string;
    child_del: number;
    parent_id: string;
    live_parent_cnt: number;
    tree_title: string;
  }>(
    `SELECT r.tree_id, r.a_id AS child_id, pa.name AS child_name, pa.is_deleted AS child_del,
            r.b_id AS parent_id,
            (SELECT COUNT(*) FROM relations r2
              WHERE r2.is_deleted = 0 AND r2.kind = 'parent' AND r2.a_id = r.a_id) AS live_parent_cnt,
            t.title AS tree_title
       FROM relations r
       JOIN persons pa ON pa.id = r.a_id
       JOIN trees t ON t.id = r.tree_id
      WHERE r.kind = 'parent' AND r.is_deleted = 1`,
  );

  const fixes: Fix[] = [];
  const skipped: string[] = [];
  for (const b of broken) {
    const owner = ownerOf.get(b.parent_id);
    if (!owner) continue;
    if (b.child_del === 1) {
      skipped.push(`${b.tree_title} / ${b.child_name}：孩子本人已删`);
      continue;
    }
    if (b.live_parent_cnt > 0) {
      skipped.push(`${b.tree_title} / ${b.child_name}：已有有效父辈，不动`);
      continue;
    }
    fixes.push({
      treeId: b.tree_id,
      treeTitle: b.tree_title,
      childId: b.child_id,
      childName: b.child_name,
      oldParentName: spouseNameOf.get(b.parent_id) ?? '',
      newParentId: owner.id,
      newParentName: owner.name,
    });
  }
  return { fixes, skipped };
}

const { fixes, skipped } = await plan();

console.log(`待修复 ${fixes.length} 处，跳过 ${skipped.length} 处`);
for (const f of fixes) {
  console.log(`  [${f.treeTitle}] ${f.childName}：${f.oldParentName}（配偶属性）→ ${f.newParentName}`);
}
for (const s of skipped) console.log(`  (跳过) ${s}`);

if (DRY_RUN || fixes.length === 0) {
  process.exit(0);
}

await withTransaction(async (conn) => {
  const now = utcNow();
  for (const f of fixes) {
    // 同向去重：已存在则不再写
    const [dup] = (await conn.query(
      `SELECT id FROM relations WHERE tree_id = ? AND a_id = ? AND b_id = ? AND kind = 'parent' AND is_deleted = 0`,
      [f.treeId, f.childId, f.newParentId],
    )) as unknown as [{ id: string }[], unknown];
    if (dup.length > 0) continue;

    await conn.query(
      `INSERT INTO relations (id, tree_id, a_id, b_id, kind, note, is_deleted)
       VALUES (?, ?, ?, ?, 'parent', '配偶迁移修复：原父辈已成为配偶属性', 0)`,
      [newId(), f.treeId, f.childId, f.newParentId],
    );
    await conn.query(
      `INSERT INTO person_changes (id, tree_id, person_id, actor_id, op, field_name, old_value, new_value, created_at)
       VALUES (?, ?, ?, 'system-repair', 'relation_add', 'parent', ?, ?, ?)`,
      [newId(), f.treeId, f.childId, f.oldParentName, f.newParentName, now],
    );
  }
});

const trees = [...new Set(fixes.map((f) => f.treeId))];
for (const t of trees) {
  const root = await refreshTreeRoot(t);
  console.log(`刷新始祖 ${t.slice(0, 8)} → ${root}`);
}

const left = await query<{ n: number }>(
  `SELECT COUNT(*) AS n FROM relations r
     JOIN persons p ON p.id = r.b_id
    WHERE r.kind = 'parent' AND r.is_deleted = 1 AND p.is_deleted = 1`,
);
console.log('修复完成。剩余「软删 parent 边指向软删人物」的记录数（历史留痕，不影响显示）:', left[0]?.n);
process.exit(0);

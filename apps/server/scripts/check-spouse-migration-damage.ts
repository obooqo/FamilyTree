import { query } from '../src/db/pool.js';

/**
 * 配偶迁移后的损伤体检（只读）。
 *
 * 迁移时把「配偶人物」软删，并把它作为「父/母」的 parent 边一起软删，
 * 于是「父母只录了一位、且录的是母亲/入赘一方」的孩子就失去了唯一父辈，
 * 在图上散成支头。本脚本列出这些孩子，以及其它结构性异常。
 */

async function main(): Promise<void> {
  // 1. 迁移前的配偶对：软删的 spouse 边 + 两端人物
  const spousePairs = await query<{
    rel_id: string;
    a_id: string;
    b_id: string;
    a_name: string;
    a_del: number;
    b_name: string;
    b_del: number;
    tree_id: string;
  }>(
    `SELECT r.id AS rel_id, r.tree_id, r.a_id, r.b_id,
            pa.name AS a_name, pa.is_deleted AS a_del,
            pb.name AS b_name, pb.is_deleted AS b_del
       FROM relations r
       JOIN persons pa ON pa.id = r.a_id
       JOIN persons pb ON pb.id = r.b_id
      WHERE r.kind = 'spouse' AND r.is_deleted = 1`,
  );

  // 配偶人物 → 本族 owner（配偶对被软删的另一端）
  const ownerOf = new Map<string, { id: string; name: string }>();
  const spouseNames = new Map<string, string>();
  for (const p of spousePairs) {
    if (p.b_del === 1 && p.a_del === 0) {
      ownerOf.set(p.b_id, { id: p.a_id, name: p.a_name });
      spouseNames.set(p.b_id, p.b_name);
    } else if (p.a_del === 1 && p.b_del === 0) {
      ownerOf.set(p.a_id, { id: p.b_id, name: p.b_name });
      spouseNames.set(p.a_id, p.a_name);
    }
  }
  console.log('识别到的配偶人物（迁移前）:', ownerOf.size);

  // 2. 断了父辈的孩子：软删的 parent 边，且父辈是配偶人物
  const broken = await query<{
    rel_id: string;
    tree_id: string;
    child_id: string;
    child_name: string;
    child_del: number;
    parent_id: string;
    live_parent_cnt: number;
  }>(
    `SELECT r.id AS rel_id, r.tree_id, r.a_id AS child_id, pa.name AS child_name, pa.is_deleted AS child_del,
            r.b_id AS parent_id,
            (SELECT COUNT(*) FROM relations r2
              WHERE r2.is_deleted = 0 AND r2.kind = 'parent'
                AND r2.a_id = r.a_id) AS live_parent_cnt
       FROM relations r
       JOIN persons pa ON pa.id = r.a_id
      WHERE r.kind = 'parent' AND r.is_deleted = 1`,
  );

  const needRepoint: {
    relId: string;
    treeId: string;
    childId: string;
    childName: string;
    oldParent: string;
    newParentId: string;
    newParentName: string;
  }[] = [];
  const skipped: string[] = [];

  for (const b of broken) {
    const owner = ownerOf.get(b.parent_id);
    if (!owner) continue; // 父辈不是配偶人物，属于普通删关系，不动
    if (b.child_del === 1) {
      skipped.push(`${b.childName}（孩子本人已删）`);
      continue;
    }
    if (b.live_parent_cnt > 0) {
      skipped.push(`${b.childName}（已有 ${b.live_parent_cnt} 位有效父辈，不动）`);
      continue;
    }
    needRepoint.push({
      relId: b.rel_id,
      treeId: b.tree_id,
      childId: b.child_id,
      childName: b.child_name,
      oldParent: spouseNames.get(b.parent_id) ?? b.parent_id.slice(0, 8),
      newParentId: owner.id,
      newParentName: owner.name,
    });
  }

  console.log(`\n需要接回主干的失踪孩子: ${needRepoint.length}`);
  for (const r of needRepoint) {
    console.log(`  [${r.treeId.slice(0, 8)}] ${r.childName}：原父辈 ${r.oldParent}（已成配偶属性）→ 改挂 ${r.newParentName}`);
  }
  if (skipped.length > 0) {
    console.log(`\n跳过 ${skipped.length} 条:`);
    for (const s of skipped) console.log('  ' + s);
  }

  // 3. 其它异常
  const liveToDeleted = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM relations r JOIN persons p ON p.id = r.b_id
      WHERE r.is_deleted = 0 AND r.kind = 'parent' AND p.is_deleted = 1`,
  );
  console.log('\n有效 parent 边指向已删人物:', liveToDeleted[0]?.n);

  const deletedAsChild = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM relations r JOIN persons p ON p.id = r.a_id
      WHERE r.is_deleted = 0 AND r.kind = 'parent' AND p.is_deleted = 1`,
  );
  console.log('有效 parent 边的主体已删（孩子是软删人物）:', deletedAsChild[0]?.n);

  const multiParent = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (
       SELECT a_id FROM relations WHERE is_deleted = 0 AND kind = 'parent'
        GROUP BY a_id HAVING COUNT(*) > 1) t`,
  );
  console.log('同时有多个有效父辈的孩子:', multiParent[0]?.n);

  const liveSpouseEdges = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM relations WHERE is_deleted = 0 AND kind <> 'parent'`,
  );
  console.log('残留非 parent 的有效关系边:', liveSpouseEdges[0]?.n);

  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

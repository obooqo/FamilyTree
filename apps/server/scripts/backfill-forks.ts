import { pool, query } from '../src/db/pool.js';
import { forkPair } from '../src/services/fork-service.js';
import { rebuildComponents } from '../src/services/matching-service.js';

interface LinkRow {
  tree_id: string;
  local_person_id: string;
  target_tree_id: string;
  target_person_id: string;
}

async function main(): Promise<void> {
  const links = await query<LinkRow>(
    'SELECT tree_id, local_person_id, target_tree_id, target_person_id FROM same_as_links',
  );
  console.log(`已确认链接 ${links.length} 条，开始回填 fork`);

  for (const l of links) {
    const r = await forkPair({
      treeA: l.tree_id,
      personA: l.local_person_id,
      treeB: l.target_tree_id,
      personB: l.target_person_id,
    });
    console.log(
      `  树 ${l.tree_id.slice(0, 6)} ← ${r.intoA.copied ? `复制 ${r.intoA.persons} 人/${r.intoA.relations} 关系` : '已复制过'}`,
    );
    console.log(
      `  树 ${l.target_tree_id.slice(0, 6)} ← ${r.intoB.copied ? `复制 ${r.intoB.persons} 人/${r.intoB.relations} 关系` : '已复制过'}`,
    );
  }

  const n = await rebuildComponents();
  console.log(`分量重建完成：${n} 人`);
}

main().then(
  () => pool.end(),
  (e) => {
    console.error(e);
    return pool.end().then(() => process.exit(1));
  },
);

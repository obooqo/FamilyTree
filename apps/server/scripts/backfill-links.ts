import { pool, query } from '../src/db/pool.js';
import { ensureTreeLink, listLinksOfTree } from '../src/services/tree-link-service.js';

/** 给已经融合过的树补上长效关联 */
async function main(): Promise<void> {
  const links = await query<{ tree_id: string; target_tree_id: string }>(
    'SELECT tree_id, target_tree_id FROM same_as_links',
  );
  const seen = new Set<string>();
  for (const l of links) {
    const key = [l.tree_id, l.target_tree_id].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const id = await ensureTreeLink(l.tree_id, l.target_tree_id);
    console.log(`关联 ${l.tree_id.slice(0, 6)} ↔ ${l.target_tree_id.slice(0, 6)}  id=${id.slice(0, 6)}`);
  }

  const trees = await query<{ id: string; title: string }>('SELECT id, title FROM trees');
  for (const t of trees) {
    const ls = await listLinksOfTree(t.id);
    if (ls.length > 0) {
      console.log(`${t.title}: ${ls.map((x) => x.peerTitle).join('、')}`);
    }
  }
}

main().then(() => pool.end());

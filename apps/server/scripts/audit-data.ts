/**
 * 数据体检（只读）。
 *
 * 只看「引用已经断掉的东西」——孤儿行、指向已删人物的边、没有主人的候选。
 * 正常软删（is_deleted = 1）留下的历史行不算孤儿，留给留痕与回溯。
 *
 * 跑法：在 apps/server 下 `tsx scripts/audit-data.ts`
 */
import { query } from '../src/db/pool.js';

interface Section {
  title: string;
  sql: string;
  note?: string;
}

const sections: Section[] = [
  {
    title: '人物 / 关系 / 姻亲 总量',
    sql: `SELECT
            (SELECT COUNT(*) FROM persons WHERE is_deleted = 0) AS persons_alive,
            (SELECT COUNT(*) FROM persons WHERE is_deleted = 1) AS persons_deleted,
            (SELECT COUNT(*) FROM relations WHERE is_deleted = 0) AS relations_alive,
            (SELECT COUNT(*) FROM relations WHERE is_deleted = 1) AS relations_deleted,
            (SELECT COUNT(*) FROM relations WHERE is_deleted = 0 AND kind <> 'parent') AS relations_non_parent,
            (SELECT COUNT(*) FROM spouses WHERE is_deleted = 0) AS spouses_alive,
            (SELECT COUNT(*) FROM person_spouses WHERE is_deleted = 0) AS links_alive`,
  },
  {
    title: '关系边指向已删/不存在的人物',
    note: '应当为 0；不为 0 说明删人时漏了边',
    sql: `SELECT COUNT(*) AS n FROM relations r
           WHERE r.is_deleted = 0
             AND (
               NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = r.a_id AND p.is_deleted = 0)
               OR NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = r.b_id AND p.is_deleted = 0)
             )`,
  },
  {
    title: '分块键指向已删/不存在的人物',
    note: '分块键是倒排索引，孤儿键会让匹配捞到空人',
    sql: `SELECT COUNT(*) AS n FROM block_keys b
           WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = b.person_id AND p.is_deleted = 0)`,
  },
  {
    title: '姻亲挂载指向已删/不存在的人物或配偶',
    sql: `SELECT COUNT(*) AS n FROM person_spouses ps
           WHERE ps.is_deleted = 0
             AND (
               NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = ps.person_id AND p.is_deleted = 0)
               OR NOT EXISTS (SELECT 1 FROM spouses s WHERE s.id = ps.spouse_id AND s.is_deleted = 0)
             )`,
  },
  {
    title: '没有任何有效挂载的姻亲（孤魂）',
    sql: `SELECT COUNT(*) AS n FROM spouses s
           WHERE s.is_deleted = 0
             AND NOT EXISTS (
               SELECT 1 FROM person_spouses ps
                WHERE ps.spouse_id = s.id AND ps.is_deleted = 0
             )`,
  },
  {
    title: '候选指向已删/不存在的人物',
    note: '候选是派生数据，脏了不影响事实，但会让人看到幽灵',
    sql: `SELECT COUNT(*) AS n FROM candidates c
           WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = c.person_a_id AND p.is_deleted = 0)
              OR NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = c.person_b_id AND p.is_deleted = 0)`,
  },
  {
    title: '身份档案指向已删/不存在的人物',
    note: '身份是合谱对位记录，删人后保留是有意的，只在人物行彻底不存在时算脏',
    sql: `SELECT COUNT(*) AS n FROM identity_members m
           WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = m.person_id)`,
  },
  {
    title: '树级数据异常（始祖为空 / 始祖已删 / 无人但有始祖）',
    sql: `SELECT
            (SELECT COUNT(*) FROM trees t WHERE t.root_person_id IS NULL
                AND EXISTS (SELECT 1 FROM persons p WHERE p.tree_id = t.id AND p.is_deleted = 0)) AS root_null,
            (SELECT COUNT(*) FROM trees t WHERE t.root_person_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = t.root_person_id AND p.is_deleted = 0)) AS root_dead,
            (SELECT COUNT(*) FROM persons p WHERE p.is_deleted = 0 AND p.tree_id NOT IN (SELECT id FROM trees)) AS person_orphan_tree`,
  },
  {
    title: '融合记录指向不存在的树',
    sql: `SELECT COUNT(*) AS n FROM tree_forks f
           WHERE NOT EXISTS (SELECT 1 FROM trees t WHERE t.id = f.target_tree_id)
              OR NOT EXISTS (SELECT 1 FROM trees t WHERE t.id = f.source_tree_id)`,
  },
  {
    title: '关联 / 关联事件指向不存在的树',
    sql: `SELECT
            (SELECT COUNT(*) FROM tree_links l
              WHERE NOT EXISTS (SELECT 1 FROM trees t WHERE t.id = l.tree_a)
                 OR NOT EXISTS (SELECT 1 FROM trees t WHERE t.id = l.tree_b)) AS links_dirty,
            (SELECT COUNT(*) FROM tree_link_events e
              WHERE NOT EXISTS (SELECT 1 FROM trees t WHERE t.id = e.to_tree_id)
                 OR NOT EXISTS (SELECT 1 FROM trees t WHERE t.id = e.from_tree_id)) AS events_dirty`,
  },
  {
    title: '派生数据新旧（components / candidates / match_runs / login_tokens）',
    sql: `SELECT
            (SELECT COUNT(*) FROM components c
              WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = c.person_id AND p.is_deleted = 0)) AS components_orphan,
            (SELECT COUNT(*) FROM candidates) AS candidates_total,
            (SELECT COUNT(*) FROM candidates WHERE status = 'open') AS candidates_open,
            (SELECT COUNT(*) FROM match_runs) AS match_runs,
            (SELECT COUNT(*) FROM login_tokens WHERE consumed_at IS NOT NULL
                OR expires_at < NOW()) AS tokens_stale`,
  },
  {
    title: '已融合但没留关联的树对（提示，不一定是错）',
    sql: `SELECT COUNT(*) AS n FROM tree_forks f
           WHERE NOT EXISTS (
             SELECT 1 FROM tree_links l
              WHERE (l.tree_a = f.target_tree_id AND l.tree_b = f.source_tree_id)
                 OR (l.tree_a = f.source_tree_id AND l.tree_b = f.target_tree_id)
           )`,
  },
];

async function main(): Promise<void> {
  for (const s of sections) {
    try {
      const rows = await query<Record<string, unknown>>(s.sql);
      const flat = rows
        .map((r) =>
          Object.entries(r)
            .map(([k, v]) => `${k}=${v === null ? 'null' : String(v)}`)
            .join(' '),
        )
        .join(' | ');
      console.log(`\n## ${s.title}`);
      if (s.note) console.log(`   ${s.note}`);
      console.log(`   ${flat}`);
    } catch (e) {
      console.log(`\n## ${s.title}\n   查询失败：${(e as Error).message}`);
    }
  }
  process.exit(0);
}

void main();

/**
 * 造两棵测试谱，专供「树级融合」验证：
 *
 * - A 账号树：三代单链，根 = 李承安 1920
 * - B 账号树：四代双分支，第二层的李承安 1920 与 A 树的根是同一个人
 *
 * 只保留一条候选（A 根 ↔ B 第二层），用于验证锚点复用与双向复制。
 * 重复执行会先清掉这两个账号名下的旧树。
 */
import { query, pool } from '../src/db/pool.js';
import { newId, utcNow } from '../src/lib/crypto.js';
import { createTree } from '../src/repos/trees.js';
import { createPerson } from '../src/repos/persons.js';
import { createRelation } from '../src/repos/relations.js';
import { refreshTreeRoot } from '../src/services/root-service.js';

const EMAIL_A = 'tree3@test.local';
const EMAIL_B = 'tree4@test.local';

async function ensureUser(email: string): Promise<string> {
  const rows = await query<{ id: string }>('SELECT id FROM users WHERE email = ?', [email]);
  if (rows[0]) return rows[0].id;
  const id = newId();
  await query('INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, NULL, ?)', [
    id,
    email,
    utcNow(),
  ]);
  return id;
}

/** 清掉某个账号名下的全部树及其人物、关系（只允许跑在测试账号上） */
async function wipeTrees(ownerId: string): Promise<void> {
  const trees = await query<{ id: string }>('SELECT id FROM trees WHERE owner_id = ?', [ownerId]);
  for (const t of trees) {
    const persons = await query<{ id: string }>('SELECT id FROM persons WHERE tree_id = ?', [t.id]);
    const ids = persons.map((p) => p.id);
    if (ids.length) {
      const ph = ids.map(() => '?').join(',');
      await query(`DELETE FROM block_keys WHERE person_id IN (${ph})`, ids);
      await query(`DELETE FROM components WHERE person_id IN (${ph})`, ids);
      await query(`DELETE FROM identity_members WHERE person_id IN (${ph})`, ids);
      await query(`DELETE FROM person_changes WHERE person_id IN (${ph})`, ids);
      await query(`DELETE FROM tree_link_events WHERE person_id IN (${ph})`, ids);
      await query(`DELETE FROM candidates WHERE person_a_id IN (${ph}) OR person_b_id IN (${ph})`, [
        ...ids,
        ...ids,
      ]);
    }
    await query('DELETE FROM relations WHERE tree_id = ?', [t.id]);
    await query('DELETE FROM persons WHERE tree_id = ?', [t.id]);
    await query('DELETE FROM tree_forks WHERE target_tree_id = ? OR source_tree_id = ?', [
      t.id,
      t.id,
    ]);
    await query('DELETE FROM tree_links WHERE tree_a = ? OR tree_b = ?', [t.id, t.id]);
    await query('DELETE FROM tree_link_events WHERE from_tree_id = ? OR to_tree_id = ?', [
      t.id,
      t.id,
    ]);
    await query('DELETE FROM same_as_links WHERE tree_id = ? OR target_tree_id = ?', [t.id, t.id]);
  }
  await query('DELETE FROM trees WHERE owner_id = ?', [ownerId]);
}

type PersonSpec = {
  key: string;
  name: string;
  year: number;
  month: number | null;
  nativePlace: string;
  gender: 'male' | 'female';
};

async function build(
  userId: string,
  title: string,
  specs: PersonSpec[],
  edges: Array<[string, string]>,
): Promise<{ treeId: string; ids: Record<string, string> }> {
  const tree = await createTree(userId, title);
  const ids: Record<string, string> = {};
  for (const s of specs) {
    const p = await createPerson(
      tree.id,
      {
        name: s.name,
        birthYear: s.year,
        birthMonth: s.month,
        nativePlace: s.nativePlace,
        gender: s.gender,
      },
      userId,
    );
    ids[s.key] = p.id;
  }
  // edges: [子, 父]
  for (const [child, parent] of edges) {
    await createRelation(tree.id, ids[child]!, ids[parent]!, 'parent', userId);
  }
  await refreshTreeRoot(tree.id);
  return { treeId: tree.id, ids };
}

const userA = await ensureUser(EMAIL_A);
const userB = await ensureUser(EMAIL_B);

await wipeTrees(userA);
await wipeTrees(userB);

// A：三代单链
const a = await build(
  userA,
  '李氏三代（测试）',
  [
    { key: 'root', name: '李承安', year: 1920, month: 3, nativePlace: '成都', gender: 'male' },
    { key: 'mid', name: '李继文', year: 1948, month: 7, nativePlace: '成都', gender: 'male' },
    { key: 'leaf', name: '李明远', year: 1975, month: 11, nativePlace: '成都', gender: 'male' },
  ],
  [
    ['mid', 'root'],
    ['leaf', 'mid'],
  ],
);

// B：四代双分支，第二层的李承安与 A 树的根是同一人
const b = await build(
  userB,
  '李氏四代（测试）',
  [
    { key: 'root', name: '李兆昌', year: 1892, month: 1, nativePlace: '绵阳', gender: 'male' },
    { key: 'l2a', name: '李承安', year: 1920, month: 3, nativePlace: '成都', gender: 'male' },
    { key: 'l2b', name: '李承平', year: 1925, month: 9, nativePlace: '绵阳', gender: 'male' },
    { key: 'l3a', name: '李继武', year: 1950, month: 5, nativePlace: '绵阳', gender: 'male' },
    { key: 'l3b', name: '李继山', year: 1953, month: 2, nativePlace: '绵阳', gender: 'male' },
    { key: 'l4a', name: '李晖', year: 1978, month: 8, nativePlace: '绵阳', gender: 'male' },
    { key: 'l4b', name: '李晖川', year: 1981, month: 12, nativePlace: '绵阳', gender: 'male' },
  ],
  [
    ['l2a', 'root'],
    ['l2b', 'root'],
    ['l3a', 'l2a'],
    ['l4a', 'l3a'],
    ['l3b', 'l2b'],
    ['l4b', 'l3b'],
  ],
);

const roots = await query<{ id: string; title: string; root_person_id: string | null }>(
  'SELECT id, title, root_person_id FROM trees WHERE id IN (?, ?)',
  [a.treeId, b.treeId],
);

console.log(
  JSON.stringify(
    {
      a: { email: EMAIL_A, treeId: a.treeId, rootName: '李承安', rootPersonId: a.ids.root },
      b: { email: EMAIL_B, treeId: b.treeId, rootName: '李兆昌', rootPersonId: b.ids.root },
      trees: roots,
    },
    null,
    1,
  ),
);

await pool.end();

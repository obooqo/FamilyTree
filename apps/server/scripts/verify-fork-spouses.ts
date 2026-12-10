/**
 * 融合复制是否带上姻亲（配偶）属性的端到端验证。
 *
 * 做法：临时建两棵树 + 少量人物（含一位带配偶的人），跑一次 forkTreeInto，
 * 检查目标树里配偶属性是否跟着人过来了；最后无论成败都清掉临时数据。
 */
import { execute, query, withTransaction } from '../src/db/pool.js';
import { forkTreeInto } from '../src/services/fork-service.js';
import { newId, utcNow } from '../src/lib/crypto.js';

async function main(): Promise<void> {
  const owner = await query<{ id: string }>("SELECT id FROM users WHERE email = 'obooqo@gmail.com'");
  const ownerId = owner[0]?.id;
  if (!ownerId) throw new Error('找不到测试 owner');

  const now = utcNow();
  const srcTree = newId();
  const dstTree = newId();
  const srcA = newId(); // 来源：带配偶的祖先
  const srcB = newId(); // 来源：其子
  const dstA = newId(); // 目标：同一个人（融合锚点）

  const insPerson = async (
    tree: string,
    id: string,
    name: string,
    year: number,
  ): Promise<void> => {
    await execute(
      `INSERT INTO persons (id, tree_id, name, birth_year, birth_month, native_place, gender,
         source, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, '成都', 'male', 'local', 0, ?, ?)`,
      [id, tree, name, year, now, now],
    );
  };

  try {
    await execute('INSERT INTO trees (id, title, owner_id, root_person_id, created_at) VALUES (?, ?, ?, NULL, ?)', [
      srcTree, '__验证-来源树', ownerId, now,
    ]);
    await execute('INSERT INTO trees (id, title, owner_id, root_person_id, created_at) VALUES (?, ?, ?, NULL, ?)', [
      dstTree, '__验证-目标树', ownerId, now,
    ]);
    await insPerson(srcTree, srcA, '验证祖', 1900);
    await insPerson(srcTree, srcB, '验证孙', 1930);
    await insPerson(dstTree, dstA, '验证祖', 1900);
    await execute(
      `INSERT INTO relations (id, tree_id, a_id, b_id, kind, note, is_deleted) VALUES (?, ?, ?, ?, 'parent', NULL, 0)`,
      [newId(), srcTree, srcB, srcA],
    );

    // 来源树的祖先带一位姻亲
    const spouseId = newId();
    await withTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO spouses (id, name, birth_year, native_place, gender, is_deleted, created_at, updated_at)
         VALUES (?, '验证配偶', 1905, '成都', 'female', 0, ?, ?)`,
        [spouseId, now, now],
      );
      await conn.query(
        `INSERT INTO person_spouses (id, person_id, spouse_id, sort_order, is_deleted, created_at, updated_at)
         VALUES (?, ?, ?, 0, 0, ?, ?)`,
        [newId(), srcA, spouseId, now, now],
      );
    });
    // 锚点人物在目标树里原本没有配偶
    const before = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM person_spouses WHERE person_id = ? AND is_deleted = 0`,
      [dstA],
    );
    console.log(`融合前：目标锚点配偶 ${before[0]?.n ?? 0} 位`);

    const res = await forkTreeInto(dstTree, srcTree, dstA, srcA);
    console.log(`融合结果：copied=${res.copied} persons=${res.persons} relations=${res.relations} spouses=${res.spouses}`);

    const after = await query<{ name: string; gender: string; birth_year: number }>(
      `SELECT s.name, s.gender, s.birth_year FROM person_spouses ps
         JOIN spouses s ON s.id = ps.spouse_id
        WHERE ps.person_id = ? AND ps.is_deleted = 0`,
      [dstA],
    );
    console.log(`融合后：目标锚点配偶 ${after.length} 位 -> ${after.map((r) => `${r.name}/${r.gender}/${r.birth_year}`).join('、')}`);
    console.log(after.length === 1 && after[0]!.name === '验证配偶' ? 'PASS：姻亲属性跟着人过来了' : 'FAIL：姻亲没复制过来');
  } finally {
    const ids = [srcTree, dstTree];
    const ph = ids.map(() => '?').join(',');
    await execute(
      `DELETE ps FROM person_spouses ps JOIN persons p ON p.id = ps.person_id WHERE p.tree_id IN (${ph})`,
      ids,
    );
    await execute(`DELETE FROM spouses WHERE name = '验证配偶'`);
    await execute(`DELETE rb FROM block_keys rb JOIN persons p ON p.id = rb.person_id WHERE p.tree_id IN (${ph})`, ids);
    await execute(
      `DELETE im FROM identity_members im JOIN persons p ON p.id = im.person_id WHERE p.tree_id IN (${ph})`,
      ids,
    );
    await execute(`DELETE FROM relations WHERE tree_id IN (${ph})`, ids);
    await execute(`DELETE FROM tree_forks WHERE target_tree_id IN (${ph}) OR source_tree_id IN (${ph})`, [...ids, ...ids]);
    await execute(`DELETE FROM person_changes WHERE tree_id IN (${ph})`, ids);
    await execute(`DELETE FROM persons WHERE tree_id IN (${ph})`, ids);
    await execute(`DELETE FROM trees WHERE id IN (${ph})`, ids);
    const left = await query<{ n: number }>('SELECT COUNT(*) AS n FROM trees WHERE title LIKE ?', ['__验证%']);
    console.log(`清理完成，残留临时树 ${left[0]?.n ?? 0} 棵`);
  }

  process.exit(0);
}

void main();

import { execute, query } from '../db/pool.js';

/**
 * 树的「根」= 始祖。
 *
 * 规则（对应产品约定「自动取无父者中辈分最高的」）：
 * 1. 无父者：没有人把 TA 当父/母的人
 * 2. 取出生年最早；同年取录入最早
 *
 * 姻亲（配偶）不是人物，它是人物身上的属性（spouses / person_spouses），
 * 不会出现在 persons 里，因此天然不可能被选成始祖 —— 不需要额外按性别或
 * 「是不是别人配偶」来排除。父系谱、母系谱一视同仁：谁在这条血脉上往上走，
 * 谁就是根，与 TA 是父还是母无关。
 */
export async function pickRootPersonId(treeId: string): Promise<string | null> {
  const persons = await query<{
    id: string;
    birth_year: number;
    gender: string;
    created_at: string;
  }>(
    `SELECT id, birth_year, gender, created_at FROM persons
      WHERE tree_id = ? AND is_deleted = 0`,
    [treeId],
  );
  if (persons.length === 0) return null;
  if (persons.length === 1) return persons[0]!.id;

  // 有父辈的人：作为 parent 关系的 a 端出现（a --parent--> b 表示「a 的父/母是 b」）
  const childRows = await query<{ a_id: string }>(
    `SELECT DISTINCT a_id FROM relations
      WHERE tree_id = ? AND kind = 'parent' AND is_deleted = 0`,
    [treeId],
  );
  const hasParent = new Set(childRows.map((r) => r.a_id));

  const roots = persons.filter((p) => !hasParent.has(p.id));
  if (roots.length === 0) return null;
  if (roots.length === 1) return roots[0]!.id;

  const byAge = (a: { birth_year: number; created_at: string }, b: typeof a): number =>
    a.birth_year - b.birth_year || String(a.created_at).localeCompare(String(b.created_at));

  return [...roots].sort(byAge)[0]!.id;
}

/** 重算并写回 trees.root_person_id */
export async function refreshTreeRoot(treeId: string): Promise<string | null> {
  const rootId = await pickRootPersonId(treeId);
  await execute('UPDATE trees SET root_person_id = ? WHERE id = ?', [rootId, treeId]);
  return rootId;
}

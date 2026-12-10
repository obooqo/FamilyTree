import type { PersonDto, RelationDto } from '../api.js';
import type { TreeNode } from './types.js';

interface BuildResult {
  roots: TreeNode[];
  /** 未挂到任何根上的孤立节点 */
  orphans: TreeNode[];
}

/**
 * 由人物 + 关系构建下行树。
 *
 * 关系语义（a --kind--> b）：
 * - parent: a 的父/母是 b  → b 是 a 的上辈
 * - child:  a 的子/女是 b  → b 是 a 的下辈
 *
 * 配偶不再来自 relations，而是人物自身的 `spouses` 属性：
 * 配偶作为属性节点挂在 owner 右侧，不参与父子递归、也不单独成为根。
 */
export function buildTree(
  persons: PersonDto[],
  relations: RelationDto[],
  meta?: (id: string) => Pick<TreeNode, 'badge' | 'hasConflict'> | null,
): BuildResult {
  const byId = new Map(persons.map((p) => [p.id, p]));
  const parentOf = new Map<string, string[]>(); // 孩子 -> 父母
  const childrenOf = new Map<string, string[]>(); // 父母 -> 孩子

  const push = (m: Map<string, string[]>, k: string, v: string): void => {
    const arr = m.get(k);
    if (arr) {
      if (!arr.includes(v)) arr.push(v);
    } else {
      m.set(k, [v]);
    }
  };

  for (const r of relations) {
    if (!byId.has(r.aId) || !byId.has(r.bId)) continue;
    if (r.kind === 'parent') {
      // a 的父母是 b
      push(parentOf, r.aId, r.bId);
      push(childrenOf, r.bId, r.aId);
    } else if (r.kind === 'child') {
      push(childrenOf, r.aId, r.bId);
      push(parentOf, r.bId, r.aId);
    }
  }

  const toNode = (id: string): TreeNode => {
    const p = byId.get(id);
    const extra = meta?.(id);
    return {
      id,
      name: p?.name ?? id,
      gender: p?.gender ?? 'unknown',
      birthYear: p?.birthYear ?? 0,
      nativePlace: p?.nativePlace ?? '',
      alive: p?.alive ?? true,
      children: [],
      ...(extra ?? {}),
    };
  };

  const spouseToNode = (ownerId: string, s: PersonDto['spouses'][number]): TreeNode => ({
    id: s.id,
    name: s.name,
    gender: s.gender ?? 'unknown',
    birthYear: s.birthYear ?? 0,
    nativePlace: s.nativePlace ?? '',
    ownerId,
    children: [],
  });

  const built = new Map<string, TreeNode>();

  /**
   * 同一父节点下的子女从左到右按出生年月排：早的靠左。
   * 没有出生年月的排在有出生信息的后面（缺数据不抢占出生顺序），
   * 都没年月时保持录入顺序（sort 稳定）。
   */
  const cmpBirth = (x: string, y: string): number => {
    const px = byId.get(x);
    const py = byId.get(y);
    const yx = px?.birthYear ?? 0;
    const yy = py?.birthYear ?? 0;
    const hasX = yx > 0;
    const hasY = yy > 0;
    if (hasX !== hasY) return hasX ? -1 : 1;
    if (!hasX) return 0;
    if (yx !== yy) return yx - yy;
    const mx = px?.birthMonth ?? 0;
    const my = py?.birthMonth ?? 0;
    return mx - my;
  };

  const buildNode = (id: string, seen: Set<string>): TreeNode => {
    const existing = built.get(id);
    if (existing) return existing;

    const node = toNode(id);
    built.set(id, node);
    seen.add(id);

    // 配偶：人物身上的属性，全部挂到右侧
    const owner = byId.get(id);
    node.spouses = (owner?.spouses ?? []).map((s) => spouseToNode(id, s));

    // 子女：只认「父/母是本节点」的孩子
    const kids = childrenOf.get(id) ?? [];
    for (const kid of kids) {
      if (seen.has(kid)) continue;
      node.children.push(buildNode(kid, seen));
    }

    // 兄弟姐妹按出生年月从左到右排
    if (node.children.length > 1) {
      node.children.sort((a, b) => cmpBirth(a.id, b.id));
    }

    return node;
  };

  const roots: TreeNode[] = [];
  const usedAsChild = new Set<string>();
  for (const [kid, parents] of parentOf) {
    if (parents.length > 0) usedAsChild.add(kid);
  }

  const seenRoot = new Set<string>();
  for (const p of persons) {
    if (usedAsChild.has(p.id)) continue;
    if (seenRoot.has(p.id)) continue;
    const node = buildNode(p.id, new Set());
    seenRoot.add(node.id);
    for (const c of node.children) seenRoot.add(c.id);
    roots.push(node);
  }

  // 剩下的是完全孤立节点
  const orphans: TreeNode[] = [];
  for (const p of persons) {
    if (!built.has(p.id) && !usedAsChild.has(p.id)) {
      orphans.push(toNode(p.id));
    }
  }

  // 多个独立棵的先后也按出生年月（同一层从左/上到右/下的观感一致）
  if (roots.length > 1) roots.sort((a, b) => cmpBirth(a.id, b.id));
  if (orphans.length > 1) orphans.sort((a, b) => cmpBirth(a.id, b.id));

  return { roots, orphans };
}

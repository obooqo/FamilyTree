import { DSU } from './dsu.js';
import type {
  FieldConflict,
  Gender,
  Person,
  Relation,
  SameAsLink,
  VirtualPerson,
  VirtualRelation,
  VirtualTree,
} from './types.js';

/** 众数：频次最高者，平手取最先出现 */
function mode<T>(values: readonly T[]): T | null {
  if (values.length === 0) return null;
  const counts = new Map<T, number>();
  for (const v of values) {
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let best: T | null = null;
  let bestCount = -1;
  for (const v of values) {
    const c = counts.get(v) ?? 0;
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

/** 收集分量内字段冲突，仅保留存在不同取值的字段 */
function collectConflicts(memberPersons: readonly Person[]): FieldConflict[] {
  const conflicts: FieldConflict[] = [];
  const check = (
    field: FieldConflict['field'],
    pick: (p: Person) => string | number | null,
  ): void => {
    const values = memberPersons.map((p) => ({ value: pick(p), personId: p.id }));
    const distinct = new Set(values.map((v) => String(v.value)));
    if (distinct.size > 1) conflicts.push({ field, values });
  };

  check('name', (p) => p.name);
  check('birthYear', (p) => p.birthYear);
  check('birthMonth', (p) => p.birthMonth);
  check('nativePlace', (p) => p.nativePlace);
  check('gender', (p) => p.gender);
  return conflicts;
}

/**
 * 虚拟树投影：事实 -> 实时视图。
 *
 * 输入全量人物、关系与已确认的 same-as 链接，
 * 输出分量聚合后的虚拟人物与去重关系。
 * 纯函数、无副作用；unlink 后重新投影即可得到拆分结果
 * （生产环境优化为只重算受影响分量）。
 */
export function projectVirtualTree(
  persons: readonly Person[],
  relations: readonly Relation[],
  links: readonly SameAsLink[],
): VirtualTree {
  const dsu = new DSU();
  for (const p of persons) dsu.add(p.id);
  for (const link of links) {
    dsu.add(link.localPersonId);
    dsu.add(link.targetPersonId);
    dsu.union(link.localPersonId, link.targetPersonId);
  }

  const byId = new Map(persons.map((p) => [p.id, p]));
  const componentMap = dsu.components();
  const virtualPersons: VirtualPerson[] = [];

  for (const [componentId, memberIds] of componentMap) {
    const memberPersons = memberIds
      .map((id) => byId.get(id))
      .filter((p): p is Person => Boolean(p));
    if (memberPersons.length === 0) continue;

    const genders = memberPersons.map((p) => p.gender);
    const knownGenders = genders.filter((g): g is Gender => g !== 'unknown');
    const months = memberPersons.map((p) => p.birthMonth).filter((m): m is number => m !== null);

    virtualPersons.push({
      componentId,
      members: memberPersons.map((p) => p.id),
      displayName: mode(memberPersons.map((p) => p.name)) ?? memberPersons[0]?.name ?? '未知',
      birthYear: mode(memberPersons.map((p) => p.birthYear)),
      birthMonth: mode(months),
      nativePlace: mode(memberPersons.map((p) => p.nativePlace)),
      gender: mode(knownGenders) ?? 'unknown',
      treeCount: new Set(memberPersons.map((p) => p.treeId)).size,
      conflicts: collectConflicts(memberPersons),
    });
  }

  // 关系投影到分量并去重，分量内部的边丢弃
  const edgeKeys = new Set<string>();
  const virtualRelations: VirtualRelation[] = [];
  for (const r of relations) {
    const ca = dsu.find(r.aId);
    const cb = dsu.find(r.bId);
    if (ca === cb) continue;
    const key = `${ca}>${cb}>${r.kind}`;
    if (!edgeKeys.has(key)) {
      edgeKeys.add(key);
      virtualRelations.push({ aComponentId: ca, bComponentId: cb, kind: r.kind });
    }
  }

  return { persons: virtualPersons, relations: virtualRelations };
}

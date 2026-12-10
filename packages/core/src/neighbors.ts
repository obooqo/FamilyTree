import type { Relation } from './types.js';

/** 一个人物的直接亲属（规范化后的无向视角）。姻亲不在关系边里，故不在此列 */
export interface Neighbors {
  parents: string[];
  children: string[];
}

function empty(): Neighbors {
  return { parents: [], children: [] };
}

/**
 * 把有向的关系边规范化为每个人物的亲属集合。
 * parent: a 的父/母是 b；child: a 的子/女是 b（老写法，仍在读历史数据）；spouse 已废弃。
 */
export function buildNeighborMap(relations: readonly Relation[]): Map<string, Neighbors> {
  const map = new Map<string, Neighbors>();

  const ensure = (id: string): Neighbors => {
    let n = map.get(id);
    if (!n) {
      n = empty();
      map.set(id, n);
    }
    return n;
  };

  const pushOnce = (list: string[], value: string): void => {
    if (!list.includes(value)) list.push(value);
  };

  for (const r of relations) {
    const na = ensure(r.aId);
    const nb = ensure(r.bId);

    // 配偶已改为人物属性（spouses / person_spouses），关系边上的 spouse 只可能是
    // 迁移前的历史残留，这里直接忽略。
    if (r.kind === 'parent') {
      pushOnce(na.parents, r.bId);
      pushOnce(nb.children, r.aId);
    } else if (r.kind === 'child') {
      pushOnce(na.children, r.bId);
      pushOnce(nb.parents, r.aId);
    }
  }

  return map;
}

import type { Relation } from './types.js';

export interface GenerationViolation {
  relationId: string;
  aComponentId: string;
  bComponentId: string;
  /** 按已有层级推导出的 b 应处辈分 */
  expectedLevel: number;
  /** b 当前实际辈分 */
  actualLevel: number;
}

/**
 * 辈分一致性校验。
 *
 * 在分量图上沿关系边做层级传播：
 * parent: level(b) = level(a) - 1；child: level(b) = level(a) + 1；spouse: 同级（已废弃，仅历史数据）。
 * 若同一分量被推导出两个不同层级，说明存在环或错代，拒绝合并并指出矛盾边。
 *
 * @param findComponent 把本地节点 id 映射到分量 id（DSU.find）
 */
export function checkGenerationConsistency(
  relations: readonly Relation[],
  findComponent: (id: string) => string,
): GenerationViolation[] {
  const levels = new Map<string, number>();
  const violations: GenerationViolation[] = [];

  for (const r of relations) {
    const ca = findComponent(r.aId);
    const cb = findComponent(r.bId);
    const delta = r.kind === 'parent' ? -1 : r.kind === 'child' ? 1 : 0;

    const la = levels.get(ca);
    const lb = levels.get(cb);

    if (la === undefined && lb === undefined) {
      levels.set(ca, 0);
      levels.set(cb, delta);
    } else if (la !== undefined && lb === undefined) {
      levels.set(cb, la + delta);
    } else if (la === undefined && lb !== undefined) {
      levels.set(ca, lb - delta);
    } else if (la !== undefined && lb !== undefined && lb !== la + delta) {
      violations.push({
        relationId: r.id,
        aComponentId: ca,
        bComponentId: cb,
        expectedLevel: la + delta,
        actualLevel: lb,
      });
    }
  }

  return violations;
}

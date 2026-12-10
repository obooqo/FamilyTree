/**
 * 并查集（Disjoint Set Union）。
 *
 * 每条确认的 same-as 链接对应一次 union；
 * 一个连通分量就是一个“虚拟人物”。
 * union/find 接近常数时间，支撑百万级节点的分量维护。
 */
export class DSU {
  private readonly parent = new Map<string, string>();
  private readonly rank = new Map<string, number>();

  add(x: string): void {
    if (!this.parent.has(x)) {
      this.parent.set(x, x);
      this.rank.set(x, 0);
    }
  }

  find(x: string): string {
    this.add(x);
    const parent = this.parent.get(x);
    if (parent === undefined) return x;
    if (parent === x) return x;
    // 路径压缩
    const root = this.find(parent);
    this.parent.set(x, root);
    return root;
  }

  /** 合并两个节点，返回合并后分量的根 */
  union(a: string, b: string): string {
    this.add(a);
    this.add(b);
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA === rootB) return rootA;

    const rankA = this.rank.get(rootA) ?? 0;
    const rankB = this.rank.get(rootB) ?? 0;
    if (rankA < rankB) {
      this.parent.set(rootA, rootB);
      return rootB;
    }
    if (rankA > rankB) {
      this.parent.set(rootB, rootA);
      return rootA;
    }
    this.parent.set(rootB, rootA);
    this.rank.set(rootA, rankA + 1);
    return rootA;
  }

  connected(a: string, b: string): boolean {
    return this.find(a) === this.find(b);
  }

  /** 导出当前全部分量：root -> 成员列表 */
  components(): Map<string, string[]> {
    const result = new Map<string, string[]>();
    for (const x of this.parent.keys()) {
      const root = this.find(x);
      const list = result.get(root);
      if (list) {
        list.push(x);
      } else {
        result.set(root, [x]);
      }
    }
    return result;
  }
}

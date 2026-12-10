import type { TreeNode } from './types.js';

/** 布局尺寸常量（世界坐标） */
export const NODE_W = 120;
export const NODE_H = 48;
export const H_GAP = 24;
export const V_GAP = 96;
export const SPOUSE_GAP = 16;
/** 多棵树之间的垂直间距 */
export const ROOT_GAP = 70;

export interface Positioned {
  node: TreeNode;
  x: number;
  y: number;
  /** 该定位是否为配偶节点 */
  isSpouse: boolean;
}

export interface TreeEdge {
  from: Positioned;
  to: Positioned;
  kind: 'child' | 'spouse';
}

export interface LayoutResult {
  nodes: Positioned[];
  edges: TreeEdge[];
  width: number;
  height: number;
}

interface SingleResult extends LayoutResult {
  /** 根节点在 layout 中的 x */
  rootX: number;
}

/**
 * 单棵下行树的层次布局：
 * - Y 轴按辈分分层
 * - 叶子从左到右分配横坐标（含配偶的单元占双倍宽度）
 * - 父节点居中于其所有子节点
 */
function layoutSingle(root: TreeNode): SingleResult {
  const nodes: Positioned[] = [];
  const edges: TreeEdge[] = [];
  let cursor = 0;

  const placeSpouses = (owner: Positioned): void => {
    let sx = owner.x + NODE_W + SPOUSE_GAP;
    for (const spouse of owner.node.spouses ?? []) {
      const sp: Positioned = {
        node: spouse,
        x: sx,
        y: owner.y,
        isSpouse: true,
      };
      nodes.push(sp);
      edges.push({ from: owner, to: sp, kind: 'spouse' });
      sx += NODE_W + SPOUSE_GAP;
    }
  };

  const walk = (node: TreeNode, depth: number): number => {
    const y = depth * V_GAP;
    const kids = node.collapsed ? [] : node.children;
    const spouseCount = node.spouses?.length ?? 0;
    const unitWidth = spouseCount > 0 ? NODE_W + spouseCount * (NODE_W + SPOUSE_GAP) : NODE_W;
    // 本子树开始前游标所在位置：父节点居中时不能越过这里，
    // 否则会向左侵占前一个兄弟子树的空间（同名分支并排时表现为重叠）
    const startX = cursor;

    if (kids.length === 0) {
      const x = cursor;
      cursor += unitWidth + H_GAP;
      const pos: Positioned = { node, x, y, isSpouse: false };
      nodes.push(pos);
      placeSpouses(pos);
      return x;
    }

    const childXs: number[] = [];
    for (const child of kids) {
      childXs.push(walk(child, depth + 1));
    }

    const minX = Math.min(...childXs);
    const maxX = Math.max(...childXs);
    // 父节点居中于其子节点；带配偶时把整单元向左补偿，避免主节点偏离子代中心
    let x = (minX + maxX) / 2;
    const span = maxX - minX + NODE_W;
    if (unitWidth > span) x = x - (unitWidth - span) / 2;
    const finalX = Math.max(startX, Math.max(0, x));
    if (finalX + unitWidth > cursor) cursor = finalX + unitWidth;

    const pos: Positioned = { node, x: finalX, y, isSpouse: false };
    nodes.push(pos);
    placeSpouses(pos);

    for (const child of kids) {
      const childPos = nodes.find((p) => p.node === child && !p.isSpouse);
      if (childPos) edges.push({ from: pos, to: childPos, kind: 'child' });
    }

    // 父节点占位也要推进游标，避免兄弟节点重叠
    const rightEdge = finalX + unitWidth + H_GAP;
    if (rightEdge > cursor) cursor = rightEdge;

    return finalX;
  };

  const rootX = walk(root, 0);

  const rightEdge = Math.max(
    ...nodes.map((p) => {
      const spouseCount = p.node.spouses?.length ?? 0;
      const w = p.isSpouse
        ? NODE_W
        : spouseCount > 0
          ? NODE_W + spouseCount * (NODE_W + SPOUSE_GAP)
          : NODE_W;
      return p.x + w;
    }),
    0,
  );
  const bottomEdge = Math.max(...nodes.map((p) => p.y), 0) + NODE_H;

  return { nodes, edges, width: rightEdge, height: bottomEdge, rootX };
}

/** 单根布局（兼容旧调用） */
export function layoutTree(root: TreeNode): LayoutResult {
  const r = layoutSingle(root);
  return { nodes: r.nodes, edges: r.edges, width: r.width, height: r.height };
}

/**
 * 多根森林布局：逐棵布局后垂直堆叠。
 * 森林中每棵树独立游标，避免互相挤压。
 */
export function layoutForest(roots: TreeNode[]): LayoutResult {
  const nodes: Positioned[] = [];
  const edges: TreeEdge[] = [];
  let offsetY = 0;
  let maxWidth = 0;

  for (const root of roots) {
    const single = layoutSingle(root);
    for (const p of single.nodes) {
      nodes.push({ ...p, y: p.y + offsetY });
    }
    for (const e of single.edges) {
      edges.push({
        from: { ...e.from, y: e.from.y + offsetY },
        to: { ...e.to, y: e.to.y + offsetY },
        kind: e.kind,
      });
    }
    maxWidth = Math.max(maxWidth, single.width);
    offsetY += single.height + ROOT_GAP;
  }

  return {
    nodes,
    edges,
    width: maxWidth,
    height: Math.max(0, offsetY - ROOT_GAP),
  };
}

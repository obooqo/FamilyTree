import type { Gender } from '@familytree/core';

/**
 * 前端下行树节点。
 * 配偶不再作为独立人物，而是挂在 owner 节点上的「属性节点」：
 * - 本族节点：spouses 数组里放它的配偶
 * - 配偶节点：ownerId 指向它属于谁，gender 统一 unknown（中性色）
 */
export interface TreeNode {
  id: string;
  name: string;
  gender: Gender;
  birthYear: number;
  nativePlace: string;
  /** true/false = 在世/离世；undefined 视为在世 */
  alive?: boolean;
  /** 本族节点的配偶（可多位） */
  spouses?: TreeNode[];
  children: TreeNode[];
  /** 运行时展开状态，不参与持久化 */
  collapsed?: boolean;
  /** 节点角标文字，如「3 棵树」 */
  badge?: string;
  /** 该人物存在字段冲突（仅共识树） */
  hasConflict?: boolean;
  /** 配偶节点：所属的本族人物 id */
  ownerId?: string;
}

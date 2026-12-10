import type { Person } from './types.js';

/** 常见汉族复姓表，用于正确切分姓氏 */
const COMPOUND_SURNAMES = new Set([
  '欧阳', '司马', '诸葛', '上官', '端木', '夏侯', '皇甫', '尉迟',
  '公孙', '慕容', '长孙', '宇文', '司徒', '鲜于', '司空', '闾丘',
  '亓官', '澹台', '公西', '巫马', '公良', '漆雕', '乐正', '拓跋',
  '夹谷', '谷梁', '段干', '百里', '东郭', '南门', '呼延', '羊舌',
]);

/** 从中文姓名中提取姓氏（单姓/复姓） */
export function surnameOf(name: string): string {
  if (name.length >= 3 && COMPOUND_SURNAMES.has(name.slice(0, 2))) {
    return name.slice(0, 2);
  }
  return name.slice(0, 1);
}

/**
 * 为一个人物生成多套 blocking key。
 * 多策略取并集：任一关键字段记错，仍能通过其他策略命中。
 */
export function blockingKeys(p: Person): string[] {
  const surname = surnameOf(p.name);
  const keys: string[] = [
    `syc:${surname}|${p.birthYear}|${p.nativePlace}`,
    `sc:${surname}|${p.nativePlace}`,
  ];
  // 出生年 ±1 窗口：容忍相邻年份记录的同一人（如 1967/1968 之分歧）
  for (const delta of [-1, 0, 1]) {
    keys.push(`sy:${surname}|${p.birthYear + delta}`);
  }
  return keys;
}

export interface BlockIndex {
  /** block key -> 该块内的 person id */
  blocks: Map<string, string[]>;
}

/** 对全量人物建立分块索引 */
export function buildBlockIndex(persons: readonly Person[]): BlockIndex {
  const blocks = new Map<string, string[]>();
  for (const p of persons) {
    for (const key of blockingKeys(p)) {
      const list = blocks.get(key);
      if (list) {
        list.push(p.id);
      } else {
        blocks.set(key, [p.id]);
      }
    }
  }
  return { blocks };
}

/**
 * 给定一个人物，返回同块内的候选 id。
 * 只在块内做两两比对，把 O(n^2) 降到可处理量级。
 */
export function candidateIdsFor(p: Person, index: BlockIndex): Set<string> {
  const result = new Set<string>();
  for (const key of blockingKeys(p)) {
    for (const id of index.blocks.get(key) ?? []) {
      if (id !== p.id) result.add(id);
    }
  }
  return result;
}

/** 统计分块后需要两两比对的候选对数（用于演示计算量下降） */
export function countBlockedPairs(index: BlockIndex): number {
  let total = 0;
  const counted = new Set<string>();
  for (const ids of index.blocks.values()) {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i];
        const b = ids[j];
        if (a === undefined || b === undefined) continue;
        const pairKey = a < b ? `${a} ${b}` : `${b} ${a}`;
        if (!counted.has(pairKey)) {
          counted.add(pairKey);
          total++;
        }
      }
    }
  }
  return total;
}

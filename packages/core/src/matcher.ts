import { buildBlockIndex, candidateIdsFor } from './blocking.js';
import { buildNeighborMap } from './neighbors.js';
import { scorePair } from './scoring.js';
import type { Candidate, Person, Relation } from './types.js';

export interface MatchInput {
  persons: readonly Person[];
  relations: readonly Relation[];
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a} ${b}` : `${b} ${a}`;
}

/**
 * 全量实体解析管线：
 * 分块索引 -> 块内跨树两两比对 -> 打分 -> 阈值过滤。
 *
 * 复杂度：O(Σ block_size²)，远低于 O(n²)。
 * 生产环境仅在初次导入或重建索引时调用。
 */
export function findCandidates(input: MatchInput, threshold = 60): Candidate[] {
  const byId = new Map(input.persons.map((p) => [p.id, p]));
  const index = buildBlockIndex(input.persons);
  const neighborMap = buildNeighborMap(input.relations);
  const seen = new Set<string>();
  const results: Candidate[] = [];

  for (const p of input.persons) {
    for (const otherId of candidateIdsFor(p, index)) {
      const other = byId.get(otherId);
      if (!other) continue;
      // 同树节点不做实体解析（同树重复录入属于数据质量问题，另案处理）
      if (other.treeId === p.treeId) continue;

      const key = pairKey(p.id, otherId);
      if (seen.has(key)) continue;
      seen.add(key);

      const { score, reasons, chainVerified } = scorePair(p, other, neighborMap, byId);
      if (score >= threshold) {
        results.push({ personAId: p.id, personBId: otherId, score, reasons, chainVerified });
      }
    }
  }

  return results.sort((x, y) => y.score - x.score);
}

/**
 * 增量实体解析：只计算指定节点的候选。
 *
 * 新节点入库后调用，只需比对同块的少量候选，
 * 避免在千万级人物库上做全量重算。
 */
export function findCandidatesFor(
  input: MatchInput,
  personId: string,
  threshold = 60,
): Candidate[] {
  const byId = new Map(input.persons.map((p) => [p.id, p]));
  const target = byId.get(personId);
  if (!target) return [];

  const index = buildBlockIndex(input.persons);
  const neighborMap = buildNeighborMap(input.relations);
  const results: Candidate[] = [];

  for (const otherId of candidateIdsFor(target, index)) {
    const other = byId.get(otherId);
    if (!other || other.treeId === target.treeId) continue;

    const { score, reasons, chainVerified } = scorePair(target, other, neighborMap, byId);
    if (score >= threshold) {
      results.push({
        personAId: target.id,
        personBId: otherId,
        score,
        reasons,
        chainVerified,
      });
    }
  }

  return results.sort((x, y) => y.score - x.score);
}

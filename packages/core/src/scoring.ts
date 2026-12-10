import type { Neighbors } from './neighbors.js';
import type { Person } from './types.js';

function emptyNeighbors(): Neighbors {
  return { parents: [], children: [] };
}

/** 编辑距离（Levenshtein），用于姓名模糊比对 */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1, // 删除
        (curr[j - 1] ?? 0) + 1, // 插入
        (prev[j - 1] ?? 0) + cost, // 替换
      );
    }
    prev = curr;
  }
  return prev[b.length] ?? 0;
}

/** 归一化姓名相似度，0-1 */
export function nameSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(a, b) / maxLen;
}

/** 集合 Jaccard 相似度，0-1 */
export function jaccard<T>(a: readonly T[], b: readonly T[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  const setB = new Set(b);
  let intersection = 0;
  for (const x of new Set(a)) {
    if (setB.has(x)) intersection++;
  }
  const unionSize = new Set([...a, ...b]).size;
  return unionSize === 0 ? 0 : intersection / unionSize;
}

/** 一条被印证的关系 */
export interface RelationMatch {
  kind: 'parent' | 'spouse' | 'child';
  /** 对得上的亲属姓名 */
  names: string[];
  points: number;
}

export interface RelationEvidence {
  matches: RelationMatch[];
  points: number;
  /**
   * 关系链印证：至少有一条亲属关系在两边都对得上。
   * 这是「两个人 + 他们之间的关系」同时成立的证据，比单点姓名相似强得多。
   */
  chainVerified: boolean;
}

export interface ScoreResult {
  score: number;
  reasons: string[];
  /** 关系链证据，供上层决定要不要由系统主动发起确认 */
  relation: RelationEvidence;
  /** 便于前端区分「单点相似」和「结构印证」 */
  chainVerified: boolean;
}

const KIND_LABEL: Record<RelationMatch['kind'], string> = {
  parent: '父/母',
  spouse: '配偶',
  child: '子/女',
};

/** 单条关系的分值上限 */
const KIND_CAP: Record<RelationMatch['kind'], { each: number; cap: number }> = {
  parent: { each: 14, cap: 28 },
  spouse: { each: 10, cap: 20 },
  child: { each: 8, cap: 24 },
};

const RELATION_TOTAL_CAP = 32;

function matchedNames(
  idsA: readonly string[],
  idsB: readonly string[],
  nameOf: (id: string) => string,
): string[] {
  const setB = new Set(idsB.map(nameOf));
  const out: string[] = [];
  for (const id of idsA) {
    const n = nameOf(id);
    if (setB.has(n) && !out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * 关系链证据：逐条比对两边的父/母、子/女是否同名，以及两边的姻亲（配偶）是否同名。
 *
 * 与「集合重合度」不同，这里只认真实同名对应，
 * 一条「双方父亲都是张德昌」就应该单独计分，不能被其它空项稀释。
 *
 * 注意：父/母与子/女走关系边；姻亲是人物身上的属性（spouses），
 * 虽然不建边、不当候选，但两边配偶同名照样是「这一家对上了」的强证据。
 */
export function relationEvidence(
  a: Person,
  b: Person,
  neighbors: Map<string, Neighbors>,
  byId: Map<string, Person>,
): RelationEvidence {
  // 没有任何关系边的人物在邻居表里不存在（姻亲不再建边，单身立谱的人就是这种），
  // 不能因此整段跳过——姻亲证据来自属性，与边无关。
  const na = neighbors.get(a.id) ?? emptyNeighbors();
  const nb = neighbors.get(b.id) ?? emptyNeighbors();

  const nameOf = (id: string): string => byId.get(id)?.name ?? id;
  const pairs: Array<[RelationMatch['kind'], readonly string[], readonly string[]]> = [
    ['parent', na.parents, nb.parents],
    ['child', na.children, nb.children],
  ];

  const matches: RelationMatch[] = [];
  let total = 0;

  for (const [kind, idsA, idsB] of pairs) {
    const names = matchedNames(idsA, idsB, nameOf);
    if (names.length === 0) continue;
    const { each, cap } = KIND_CAP[kind];
    const points = Math.min(names.length * each, cap);
    total += points;
    matches.push({ kind, names, points });
  }

  // 姻亲：属性同名即可对上，不依赖关系边
  const spouseNamesA = new Set(a.spouseNames ?? []);
  const spouseNames = [...new Set(b.spouseNames ?? [])].filter((n) => spouseNamesA.has(n));
  if (spouseNames.length > 0) {
    const { each, cap } = KIND_CAP.spouse;
    const points = Math.min(spouseNames.length * each, cap);
    total += points;
    matches.push({ kind: 'spouse', names: spouseNames, points });
  }

  return {
    matches,
    points: Math.min(total, RELATION_TOTAL_CAP),
    chainVerified: matches.length > 0,
  };
}

/**
 * 对两个跨树节点打分（满分 100）。
 *
 * 权重设计（合计 100）：
 *   姓名 30、出生年 18、出生月 4、城市 10、性别 6、关系链 32
 *
 * 关系链是区分度最高的信号，所以给到近三分之一。
 * 各项刻意留有余量，避免像旧版那样大量候选饱和在 100 分上看不出差别。
 */
export function scorePair(
  a: Person,
  b: Person,
  neighbors: Map<string, Neighbors>,
  byId: Map<string, Person>,
): ScoreResult {
  let score = 0;
  const reasons: string[] = [];

  // 1. 姓名
  const nameSim = nameSimilarity(a.name, b.name);
  if (nameSim === 1) {
    score += 30;
    reasons.push('姓名完全一致 (+30)');
  } else if (nameSim >= 0.5) {
    const pts = Math.round(nameSim * 22);
    score += pts;
    reasons.push(`姓名相似 ${a.name}/${b.name} (+${pts})`);
  }

  // 2. 出生年
  const yearDiff = Math.abs(a.birthYear - b.birthYear);
  if (yearDiff === 0) {
    score += 18;
    reasons.push('出生年一致 (+18)');
  } else if (yearDiff === 1) {
    score += 12;
    reasons.push('出生年相差 1 年 (+12)');
  } else if (yearDiff === 2) {
    score += 6;
    reasons.push('出生年相差 2 年 (+6)');
  } else if (yearDiff === 3) {
    score += 2;
    reasons.push('出生年相差 3 年 (+2)');
  }

  // 3. 出生月
  if (a.birthMonth !== null && b.birthMonth !== null && a.birthMonth === b.birthMonth) {
    score += 4;
    reasons.push('出生月一致 (+4)');
  }

  // 4. 籍贯
  if (a.nativePlace === b.nativePlace) {
    score += 10;
    reasons.push(`籍贯一致 ${a.nativePlace} (+10)`);
  }

  // 5. 性别
  if (a.gender !== 'unknown' && a.gender === b.gender) {
    score += 6;
    reasons.push('性别一致 (+6)');
  }

  // 6. 关系链：逐条同名关系
  const relation = relationEvidence(a, b, neighbors, byId);
  if (relation.points > 0) {
    score += relation.points;
    for (const m of relation.matches) {
      reasons.push(`两边${KIND_LABEL[m.kind]}都是 ${m.names.join('、')} (+${m.points})`);
    }
  }

  return {
    score: Math.min(100, score),
    reasons,
    relation,
    chainVerified: relation.chainVerified,
  };
}

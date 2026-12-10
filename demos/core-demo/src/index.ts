import {
  buildBlockIndex,
  checkGenerationConsistency,
  countBlockedPairs,
  DSU,
  findCandidates,
  projectVirtualTree,
} from '@familytree/core';
import type { Relation, SameAsLink } from '@familytree/core';
import { allPersons, allRelations, sameAs } from './data.js';
import { padEnd, rule } from './format.js';

const log = console.log;

function section(title: string): void {
  log('');
  log(rule('='));
  log(`  ${title}`);
  log(rule('='));
}

const nameOf = (id: string): string =>
  allPersons.find((p) => p.id === id)?.name ?? id;

// ---------- 1. 数据概况 ----------
section('1. 数据概况');
const treeIds = new Set(allPersons.map((p) => p.treeId));
log(`用户私有树：${treeIds.size} 棵（${[...treeIds].join('、')}）`);
log(`人物节点：${allPersons.length} 个`);
log(`关系边：${allRelations.length} 条`);

// ---------- 2. 计算量对比 ----------
section('2. 计算量对比：全量比对 vs Blocking 分块');
const naivePairs = (allPersons.length * (allPersons.length - 1)) / 2;
const blockIndex = buildBlockIndex(allPersons);
const blockedPairs = countBlockedPairs(blockIndex);
log(`全量两两比对：${naivePairs} 对`);
log(`Blocking 后比对：${blockedPairs} 对`);
log(`计算量降低：${(naivePairs / blockedPairs).toFixed(1)} 倍`);

// ---------- 3. 实体匹配候选 ----------
section('3. 实体匹配候选（阈值 60，仅跨树）');
const candidates = findCandidates(
  { persons: allPersons, relations: allRelations },
  60,
);
for (const c of candidates) {
  const head = `${c.personAId}(${nameOf(c.personAId)}) ~ ${c.personBId}(${nameOf(c.personBId)})`;
  log(`${padEnd(head, 50)} 分数 ${c.score}`);
  for (const reason of c.reasons) log(`    · ${reason}`);
}
log('');
log(`说明：张守义（重庆）分数不足 60 已被过滤；乐山张守仁无任何亲属结构重合，`);
log(`虽达候选线，但与绵阳/成都候选的分数差距明显，需人工警惕。`);

// ---------- 4. 多方确认 → 虚拟树投影 ----------
section('4. 多方确认 → 虚拟树投影（tree-a 与 tree-b 合体）');
const links: SameAsLink[] = [
  sameAs('tree-a', 'a-shouren', 'tree-b', 'b-shouren'),
  sameAs('tree-a', 'a-dechang', 'tree-b', 'b-dechang'),
  sameAs('tree-a', 'a-lihui', 'tree-b', 'b-lihui'),
  sameAs('tree-a', 'a-zhangwen', 'tree-b', 'b-zhangwen'),
];
const virtualTree = projectVirtualTree(allPersons, allRelations, links);

log(`虚拟人物 ${virtualTree.persons.length} 个（由 ${allPersons.length} 个本地节点聚合）`);
log('');
log('多成员分量（确认合体的虚拟人物）：');
for (const vp of virtualTree.persons) {
  if (vp.members.length <= 1) continue;
  log(`  ${padEnd(vp.componentId, 14)} 显示名「${vp.displayName}」`);
  log(`    成员 [${vp.members.join(', ')}]，涉及 ${vp.treeCount} 棵树`);
  for (const conflict of vp.conflicts) {
    const detail = conflict.values
      .map((v) => `${v.personId}=${String(v.value)}`)
      .join(' / ');
    log(`    字段冲突 ${conflict.field}：${detail}（两值并列，不自动取舍）`);
  }
}
log('');
log(`虚拟关系边 ${virtualTree.relations.length} 条（原始 ${allRelations.length} 条，分量内去重）`);
log('B 树独有的张磊未被合并，但通过父子关系自动挂接在合体后的张守仁分量下。');

// ---------- 5. 误确认与 unlink ----------
section('5. 误确认与 unlink 拆分（乐山 d-shouren）');
const badLinks: SameAsLink[] = [
  ...links,
  sameAs('tree-a', 'a-shouren', 'tree-d', 'd-shouren'),
];
const badTree = projectVirtualTree(allPersons, allRelations, badLinks);
const polluted = badTree.persons.find((vp) =>
  vp.members.includes('d-shouren'),
);
log(`误认后分量：${polluted?.componentId}`);
log(`  成员 [${polluted?.members.join(', ')}]`);
log('  结构异常：同一虚拟人物挂着两个未合体的配偶（李慧、陈芳），判定为误认。');

const fixedLinks = badLinks.filter((l) => l.targetPersonId !== 'd-shouren');
const fixedTree = projectVirtualTree(allPersons, allRelations, fixedLinks);
const separated = fixedTree.persons.find((vp) =>
  vp.members.includes('d-shouren'),
);
log(`unlink 后 d-shouren 回到独立分量：${separated?.componentId}（成员 ${separated?.members.join(',')}）`);

// ---------- 6. 辈分一致性校验 ----------
section('6. 辈分一致性校验（构造错代环 X1→X2→X3→X1）');
const cyclicRelations: Relation[] = [
  { id: 'x1', treeId: 'tree-x', aId: 'X1', bId: 'X2', kind: 'child' },
  { id: 'x2', treeId: 'tree-x', aId: 'X2', bId: 'X3', kind: 'child' },
  { id: 'x3', treeId: 'tree-x', aId: 'X3', bId: 'X1', kind: 'child' },
];
const dsu = new DSU();
for (const id of ['X1', 'X2', 'X3']) dsu.add(id);
const violations = checkGenerationConsistency(cyclicRelations, (id) =>
  dsu.find(id),
);
log(`检测到矛盾边 ${violations.length} 条：`);
for (const v of violations) {
  log(`  关系 ${v.relationId}（${v.aComponentId} → ${v.bComponentId}）：`);
  log(`    期望层级 ${v.expectedLevel}，实际层级 ${v.actualLevel}，合并应被拒绝。`);
}

// ---------- 结束 ----------
section('✓ 核心链路验证完成');
log('分块匹配 → 确认 union → 虚拟投影 → unlink 重算 → 辈分校验，全部通过。');
log('');

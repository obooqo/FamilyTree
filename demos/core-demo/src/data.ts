import type {
  Gender,
  Person,
  Relation,
  SameAsLink,
} from '@familytree/core';

/**
 * 仿真场景：四棵用户私有树
 *
 * tree-a  成都张家：张守仁一家（含父母张德昌、王秀兰）
 * tree-b  绵阳张家：失散支重建，张守仁生年记为 1968（A 记 1967），
 *                   独有一子张磊，其余亲属高度重合
 * tree-c  重庆张家：同姓无关，张守义、张建国
 * tree-d  乐山张家：另一个张守仁，配偶陈芳，结构完全不同，易误认
 */

function p(
  id: string,
  treeId: string,
  name: string,
  birthYear: number,
  gender: Gender,
  nativePlace: string,
  birthMonth: number | null = null,
): Person {
  return { id, treeId, name, birthYear, birthMonth, nativePlace, gender };
}

let relationSeq = 0;
function child(treeId: string, parentId: string, childId: string): Relation {
  return {
    id: `r-${(++relationSeq).toString().padStart(2, '0')}`,
    treeId,
    aId: parentId,
    bId: childId,
    kind: 'child',
  };
}

function spouse(treeId: string, a: string, b: string): Relation {
  return {
    id: `r-${(++relationSeq).toString().padStart(2, '0')}`,
    treeId,
    aId: a,
    bId: b,
    kind: 'spouse',
  };
}

export const allPersons: Person[] = [
  // tree-a 成都
  p('a-dechang', 'tree-a', '张德昌', 1935, 'male', '成都'),
  p('a-xiulan', 'tree-a', '王秀兰', 1938, 'female', '成都'),
  p('a-shouren', 'tree-a', '张守仁', 1967, 'male', '成都', 3),
  p('a-lihui', 'tree-a', '李慧', 1969, 'female', '成都'),
  p('a-zhangwen', 'tree-a', '张文', 1995, 'male', '成都'),
  p('a-zhangjing', 'tree-a', '张静', 1998, 'female', '成都'),

  // tree-b 绵阳（失散支）
  p('b-dechang', 'tree-b', '张德昌', 1935, 'male', '绵阳'),
  p('b-shouren', 'tree-b', '张守仁', 1968, 'male', '绵阳'),
  p('b-lihui', 'tree-b', '李慧', 1969, 'female', '绵阳'),
  p('b-zhangwen', 'tree-b', '张文', 1995, 'male', '绵阳'),
  p('b-zhanglei', 'tree-b', '张磊', 2001, 'male', '绵阳'),

  // tree-c 重庆（无关）
  p('c-jianguo', 'tree-c', '张建国', 1958, 'male', '重庆'),
  p('c-shouyi', 'tree-c', '张守义', 1967, 'male', '重庆'),
  p('c-chenfang', 'tree-c', '陈芳', 1970, 'female', '重庆'),

  // tree-d 乐山（另一个张守仁）
  p('d-shouren', 'tree-d', '张守仁', 1967, 'male', '乐山'),
  p('d-chenfang', 'tree-d', '陈芳', 1972, 'female', '乐山'),
  p('d-zitao', 'tree-d', '张涛', 1996, 'male', '乐山'),
];

export const allRelations: Relation[] = [
  // tree-a
  spouse('tree-a', 'a-dechang', 'a-xiulan'),
  child('tree-a', 'a-dechang', 'a-shouren'),
  child('tree-a', 'a-xiulan', 'a-shouren'),
  spouse('tree-a', 'a-shouren', 'a-lihui'),
  child('tree-a', 'a-shouren', 'a-zhangwen'),
  child('tree-a', 'a-lihui', 'a-zhangwen'),
  child('tree-a', 'a-shouren', 'a-zhangjing'),
  child('tree-a', 'a-lihui', 'a-zhangjing'),

  // tree-b
  child('tree-b', 'b-dechang', 'b-shouren'),
  spouse('tree-b', 'b-shouren', 'b-lihui'),
  child('tree-b', 'b-shouren', 'b-zhangwen'),
  child('tree-b', 'b-lihui', 'b-zhangwen'),
  child('tree-b', 'b-shouren', 'b-zhanglei'),
  child('tree-b', 'b-lihui', 'b-zhanglei'),

  // tree-c
  child('tree-c', 'c-jianguo', 'c-shouyi'),
  spouse('tree-c', 'c-shouyi', 'c-chenfang'),

  // tree-d
  spouse('tree-d', 'd-shouren', 'd-chenfang'),
  child('tree-d', 'd-shouren', 'd-zitao'),
  child('tree-d', 'd-chenfang', 'd-zitao'),
];

let linkSeq = 0;

/** 构造一条已确认的 same-as 链接 */
export function sameAs(
  treeId: string,
  localPersonId: string,
  targetTreeId: string,
  targetPersonId: string,
): SameAsLink {
  return {
    id: `l-${(++linkSeq).toString().padStart(2, '0')}`,
    treeId,
    localPersonId,
    targetTreeId,
    targetPersonId,
    confirmedBy: treeId,
    createdAt: '2026-12-07',
  };
}

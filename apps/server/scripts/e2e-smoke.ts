/**
 * 端到端冒烟测试：认证 → 建树 → 录人 → 关系 → 增量匹配 → 候选确认 → 虚拟树
 * 直接打真实 API，验证整条链路。
 */
const BASE = 'http://localhost:3000/api';

interface Json {
  [k: string]: unknown;
}

let cookie = '';

async function call(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: Json }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0] ?? '';
  const text = await res.text();
  let data: Json = {};
  try {
    data = JSON.parse(text) as Json;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

function log(label: string, v: unknown): void {
  console.log(`\n>>> ${label}`);
  console.log(JSON.stringify(v, null, 2).slice(0, 900));
}

async function main(): Promise<void> {
  // 1. 未登录访问受保护接口
  const unauth = await call('GET', '/trees');
  log('未登录访问 /trees（应 401）', unauth);

  // 2. 申请魔法链接
  const req = await call('POST', '/auth/magic-link', { email: 'zhang@example.com' });
  log('申请魔法链接', req);
  const devLink = String(req.data.devLink ?? '');
  const token = decodeURIComponent(devLink.split('token=')[1] ?? '');

  // 3. 校验令牌换 session
  const verify = await call('POST', '/auth/verify', { token });
  log('校验令牌（应返回 ok 并下发 cookie）', { status: verify.status, data: verify.data, cookie });

  // 4. 令牌复用应失败（一次性）
  const reuse = await call('POST', '/auth/verify', { token });
  log('重复使用同一令牌（应 401）', reuse);

  // 5. 当前用户
  const me = await call('GET', '/auth/me');
  log('当前用户', me);

  // 6. 建树
  const tree = await call('POST', '/trees', { title: '成都张氏族谱' });
  log('建树', tree);
  const treeId = String(tree.data.id ?? '');

  // 7. 录人
  const people = [
    { name: '张德昌', birthYear: 1935, nativePlace: '成都', gender: 'male' },
    { name: '张守仁', birthYear: 1967, birthMonth: 3, nativePlace: '成都', gender: 'male' },
    { name: '张文', birthYear: 1995, nativePlace: '成都', gender: 'male' },
  ];
  const ids: string[] = [];
  for (const p of people) {
    const r = await call('POST', `/trees/${treeId}/persons`, p);
    ids.push(String(r.data.id ?? ''));
    console.log(`录入 ${p.name} -> ${r.status} ${r.data.id}`);
  }

  // 8. 建关系
  const rel1 = await call('POST', `/trees/${treeId}/relations`, {
    aId: ids[1],
    bId: ids[0],
    kind: 'parent',
  });
  log('关系：张守仁 的父 是 张德昌', rel1);
  const rel2 = await call('POST', `/trees/${treeId}/relations`, {
    aId: ids[2],
    bId: ids[1],
    kind: 'parent',
  });
  log('关系：张文的父 是 张守仁', rel2);

  // 9. 读回
  const list = await call('GET', `/trees/${treeId}/persons`);
  log(`树内人物数（应为 3）`, { count: Array.isArray(list.data) ? (list.data as unknown[]).length : -1 });

  const rels = await call('GET', `/trees/${treeId}/relations`);
  log('树内关系数（应为 2）', { count: Array.isArray(rels.data) ? (rels.data as unknown[]).length : -1 });

  // 10. 校验：4 字节字符应被拒绝（避免静默丢字）
  const bad = await call('POST', `/trees/${treeId}/persons`, {
    name: '𠮷',
    birthYear: 1900,
    nativePlace: '成都',
    gender: 'male',
  });
  log('录入 4 字节字符（应 400 并明确提示）', bad);

  // 11. 第二棵树（模拟失散支），触发跨树匹配
  const tree2 = await call('POST', '/trees', { title: '绵阳张氏支谱' });
  const tree2Id = String(tree2.data.id ?? '');
  const p2 = await call('POST', `/trees/${tree2Id}/persons`, {
    name: '张守仁',
    birthYear: 1968,
    nativePlace: '绵阳',
    gender: 'male',
  });
  log('第二棵树录入同名人物（应生成候选）', { id: p2.data.id });

  // 12. 查询候选
  const cands = await call('GET', `/candidates?limit=10`);
  log('候选列表', cands);
  const candArr = Array.isArray(cands.data) ? (cands.data as Array<Json>) : [];
  const first = candArr[0];

  if (first) {
    // 13. 确认候选
    const conf = await call('POST', `/candidates/${String(first.id)}/confirm`);
    log('确认候选（应建立链接并重建分量）', conf);

    // 14. 虚拟树
    const vt = await call('GET', '/virtual-tree');
    const vtp = (vt.data as Json).persons as Array<Json> | undefined;
    log('虚拟树', {
      personCount: vtp?.length,
      merged: vtp?.filter((p) => Array.isArray(p.members) && (p.members as unknown[]).length > 1)
        .map((p) => ({ name: p.displayName, members: p.members, conflicts: p.conflicts })),
    });
  }

  // 15. 退出
  const out = await call('POST', '/auth/logout');
  log('退出登录', out);
  const afterOut = await call('GET', '/trees');
  log('退出后访问 /trees（应 401）', { status: afterOut.status });
}

main().catch((e) => {
  console.error('测试失败:', e);
  process.exit(1);
});

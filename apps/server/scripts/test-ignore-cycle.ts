/**
 * 测试用：跑一遍「寻找族人 → 忽略 → 再寻找」的完整回路。
 *
 * 前置：数据是 scripts\seed-two-trees.ts 建的两棵对照谱
 *      （李氏三代 3 人 / 李氏四代 7 人，第二层李承安与三代树的始祖同名同年）。
 *
 * 每次跑之前会先清空候选状态（等同 reset-test-candidates.ts），所以可以反复执行。
 *
 * 用法（apps/server 目录下）：
 *   & "D:\Works\FamilyTree\demos\core-demo\node_modules\.bin\tsx.cmd" scripts\test-ignore-cycle.ts
 */
process.env.MATCH_DAILY_LIMIT = 'off';

const { searchKin, matchStatus } = await import('../src/services/match-run-service.js');
const { listCandidates, dismissCandidate } = await import('../src/services/matching-service.js');
const { execute } = await import('../src/db/pool.js');

const T3U = '5db3cac5-f0df-488e-b451-cc7e0ba24d72'; // tree3@test.local
const T3T = '2f8c72ef-a00a-4077-a9d2-9f179abb3e42'; // 李氏三代（测试）
const T4U = '8f6223e4-8cbe-4077-8000-3bdd62f8a833'; // tree4@test.local
const T4T = '656ab4b7-4f06-4e5d-bd70-f0f5cea69f00'; // 李氏四代（测试）

async function view() {
  const a = await listCandidates(T3U);
  const b = await listCandidates(T4U);
  const score = a[0]?.score ?? b[0]?.score;
  console.log(`      tree3 ${a.length} 条 | tree4 ${b.length} 条${score ? ` | ${score} 分` : ''}`);
  return { t3: a, t4: b };
}

await execute('DELETE FROM messages WHERE candidate_id IS NOT NULL');
await execute('DELETE FROM candidate_consents');
await execute('DELETE FROM candidates');
await execute('DELETE FROM match_runs');
console.log('—— 已清空候选状态 ——\n');

const st = await matchStatus(T3U);
console.log('[1] 配额', st.trees.map((t) => `${t.title} canRun=${t.canRun}`).join(' / '));

console.log('\n[2] tree3 寻找族人');
console.log('      ', JSON.stringify(await searchKin(T3U, T3T)));
const first = await view();
const cand = first.t3[0];
if (!cand) {
  console.log('\n没有候选，后面的流程跳过。');
  process.exit(0);
}

console.log('\n[3] tree3 当天再找一次（不该被每日一次挡住，也不该重复建）');
console.log('      ', JSON.stringify(await searchKin(T3U, T3T)));
await view();

console.log('\n[4] tree3 忽略');
await dismissCandidate(cand.id, T3U);
await view();

console.log('\n[5] tree3 忽略后再寻找（应当重新出现）');
console.log('      ', JSON.stringify(await searchKin(T3U, T3T)));
await view();

console.log('\n[6] tree4 忽略');
await dismissCandidate(cand.id, T4U);
await view();

console.log('\n[7] tree3 再寻找（对方忽略了，我这侧仍应在，且不重复）');
console.log('      ', JSON.stringify(await searchKin(T3U, T3T)));
await view();

console.log('\n[8] tree3 也忽略（双方都忽略 → 彻底作废）');
await dismissCandidate(cand.id, T3U);
await view();

console.log('\n[9] tree3 再寻找（双方都作废的不会自己复活）');
console.log('      ', JSON.stringify(await searchKin(T3U, T3T)));
await view();

process.exit(0);

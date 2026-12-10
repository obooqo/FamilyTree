/**
 * 测试用：把候选相关的状态全部清空，方便反复验证「寻找族人 → 忽略 → 再寻找」。
 *
 * 只清派生数据（候选、双方表态、候选内私信、当日配额记录），
 * 不动人物、关系树、长期关联。
 *
 * 用法：在 apps/server 下
 *   & "D:\Works\FamilyTree\demos\core-demo\node_modules\.bin\tsx.cmd" scripts\reset-test-candidates.ts
 */
import { execute, query } from '../src/db/pool.js';

const before = await query<{ n: number }>('SELECT COUNT(*) AS n FROM candidates');

await execute('DELETE FROM messages WHERE candidate_id IS NOT NULL');
await execute('DELETE FROM candidate_consents');
await execute('DELETE FROM candidates');
await execute('DELETE FROM match_runs');

console.log(`已清空候选 ${before[0]?.n ?? 0} 条，以及对应的表态、私信、配额记录。`);
console.log('下一步：在界面上按「寻找族人」，或跑 scripts\\test-ignore-cycle.ts 看完整流程。');
process.exit(0);

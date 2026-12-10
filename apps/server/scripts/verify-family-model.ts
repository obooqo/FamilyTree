/**
 * 一次性验收脚本（血缘/姻亲模型改造后跑）：
 * 1) 全部树的始祖在改用「无父者取最早」后是否发生变化
 * 2) loadFacts 是否把姻亲姓名挂到人物上
 * 3) copySpousesIn 是否能正确复制配偶属性（事务内验证后回滚，不写库）
 */
import { query, withTransaction } from '../src/db/pool.js';
import { pickRootPersonId, refreshTreeRoot } from '../src/services/root-service.js';
import { loadFacts } from '../src/services/matching-service.js';
import { copySpousesIn } from '../src/repos/spouses.js';
import { newId } from '../src/lib/crypto.js';

async function main(): Promise<void> {
  console.log('=== 1. 始祖重算（旧值 vs 新规则） ===');
  const trees = await query<{ id: string; title: string; root_person_id: string | null }>(
    'SELECT id, title, root_person_id FROM trees',
  );
  for (const t of trees) {
    const next = await pickRootPersonId(t.id);
    const name = async (id: string | null): Promise<string> => {
      if (!id) return '(空)';
      const r = await query<{ name: string }>('SELECT name FROM persons WHERE id = ?', [id]);
      return r[0]?.name ?? `(已删 ${id.slice(0, 8)})`;
    };
    const before = await name(t.root_person_id);
    const after = await name(next);
    const flag = t.root_person_id === next ? '' : '  <== 变了';
    console.log(`${t.title}: ${before} -> ${after}${flag}`);
    if (t.root_person_id !== next) await refreshTreeRoot(t.id);
  }

  console.log('\n=== 2. 姻亲姓名是否进入匹配事实 ===');
  const facts = await loadFacts();
  const probe = ['胡先文', '胡文励', '张德昌', '胡承英'];
  for (const n of probe) {
    const p = facts.persons.find((x) => x.name === n);
    if (!p) {
      console.log(`${n}: 未找到`);
      continue;
    }
    console.log(`${n}: spouseNames=[${(p.spouseNames ?? []).join('、')}]`);
  }
  const withSpouse = facts.persons.filter((p) => (p.spouseNames ?? []).length > 0).length;
  console.log(`带姻亲属性的人物：${withSpouse} / ${facts.persons.length}`);

  console.log('\n=== 3. copySpousesIn 冒烟测试（事务内，结束回滚） ===');
  const owner = facts.persons.find((p) => p.name === '胡先文');
  if (!owner) {
    console.log('找不到 胡先文，跳过');
  } else {
    const fakeId = newId();
    let copied = 0;
    await withTransaction(async (conn) => {
      copied = await copySpousesIn(conn, owner.id, fakeId);
      const [rows] = (await conn.query(
        `SELECT s.name, s.gender FROM person_spouses ps JOIN spouses s ON s.id = ps.spouse_id
          WHERE ps.person_id = ? AND ps.is_deleted = 0`,
        [fakeId],
      )) as unknown as [{ name: string; gender: string }[], unknown];
      console.log(`复制条数=${copied}，明细=${rows.map((r) => `${r.name}/${r.gender}`).join('、') || '无'}`);
      throw new Error('__rollback__');
    }).catch((e: unknown) => {
      if ((e as Error).message !== '__rollback__') throw e;
    });
    const [left] = await query<{ n: number }>(
      'SELECT COUNT(*) AS n FROM person_spouses WHERE person_id = ?',
      [fakeId],
    );
    console.log(`回滚后残留：${left?.n ?? 0} 条（应为 0）`);
  }

  process.exit(0);
}

void main();

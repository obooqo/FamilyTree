/**
 * 数据清理：只删「断掉的引用」和「过期的临时记录」，不碰任何事实数据。
 *
 * 默认只报告（dry-run），加 --apply 才真正执行。
 * 在 apps/server 下跑：`tsx scripts/cleanup-orphans.ts [--apply]`
 *
 * 清理范围：
 * 1. 过期/已用的登录令牌（一次性，没有保留价值）
 * 2. block_keys 指向已删/不存在的人物
 * 3. 关系边指向已删/不存在的人物（软删）
 * 4. person_spouses 指向已删/不存在的人物或配偶
 * 5. 没有任何有效挂载的姻亲
 * 6. candidates 指向已删/不存在的人物（连带 consent 与消息）
 * 7. components 里的孤儿分量
 * 8. identity_members 指向彻底不存在的人物行
 *
 * 保留不动：软删的人物、关系、姻亲，以及 person_changes 留痕——那是历史。
 */
import { execute, query, withTransaction } from '../src/db/pool.js';

const APPLY = process.argv.includes('--apply');

interface CountRow {
  n: number;
}

const count = async (sql: string, params: unknown[] = []): Promise<number> => {
  const rows = await query<CountRow>(sql, params);
  return Number(rows[0]?.n ?? 0);
};

const DEAD_PERSON_A = `NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = r.a_id AND p.is_deleted = 0)`;
const DEAD_PERSON_B = `NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = r.b_id AND p.is_deleted = 0)`;

async function main(): Promise<void> {
  console.log(APPLY ? '=== 开始清理（--apply） ===' : '=== 预演（不写库，加 --apply 才执行） ===');

  const plan: Array<{ title: string; before: number; run: () => Promise<unknown> }> = [
    {
      title: '过期/已用的登录令牌',
      before: await count(
        'SELECT COUNT(*) AS n FROM login_tokens WHERE consumed_at IS NOT NULL OR expires_at < NOW()',
      ),
      run: () =>
        execute('DELETE FROM login_tokens WHERE consumed_at IS NOT NULL OR expires_at < NOW()'),
    },
    {
      title: '孤儿分块键',
      before: await count(
        `SELECT COUNT(*) AS n FROM block_keys b
          WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = b.person_id AND p.is_deleted = 0)`,
      ),
      run: () =>
        execute(
          `DELETE b FROM block_keys b
            WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = b.person_id AND p.is_deleted = 0)`,
        ),
    },
    {
      title: '指向已删人物的关系边（软删）',
      before: await count(
        `SELECT COUNT(*) AS n FROM relations r WHERE r.is_deleted = 0 AND (${DEAD_PERSON_A} OR ${DEAD_PERSON_B})`,
      ),
      run: () =>
        execute(
          `UPDATE relations r SET is_deleted = 1
            WHERE r.is_deleted = 0 AND (${DEAD_PERSON_A} OR ${DEAD_PERSON_B})`,
        ),
    },
    {
      title: '指向已删人物的姻亲挂载',
      before: await count(
        `SELECT COUNT(*) AS n FROM person_spouses ps
          WHERE ps.is_deleted = 0
            AND (NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = ps.person_id AND p.is_deleted = 0)
              OR NOT EXISTS (SELECT 1 FROM spouses s WHERE s.id = ps.spouse_id AND s.is_deleted = 0))`,
      ),
      run: () =>
        execute(
          `UPDATE person_spouses ps SET is_deleted = 1
            WHERE ps.is_deleted = 0
              AND (NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = ps.person_id AND p.is_deleted = 0)
                OR NOT EXISTS (SELECT 1 FROM spouses s WHERE s.id = ps.spouse_id AND s.is_deleted = 0))`,
        ),
    },
    {
      title: '没有有效挂载的姻亲（软删）',
      before: await count(
        `SELECT COUNT(*) AS n FROM spouses s
          WHERE s.is_deleted = 0
            AND NOT EXISTS (SELECT 1 FROM person_spouses ps WHERE ps.spouse_id = s.id AND ps.is_deleted = 0)`,
      ),
      run: () =>
        execute(
          `UPDATE spouses s SET is_deleted = 1
            WHERE s.is_deleted = 0
              AND NOT EXISTS (SELECT 1 FROM person_spouses ps WHERE ps.spouse_id = s.id AND ps.is_deleted = 0)`,
        ),
    },
    {
      title: '指向已删人物的候选（连带表态与私信）',
      before: await count(
        `SELECT COUNT(*) AS n FROM candidates c
          WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = c.person_a_id AND p.is_deleted = 0)
             OR NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = c.person_b_id AND p.is_deleted = 0)`,
      ),
      run: () =>
        withTransaction(async (conn) => {
          const dirty = `SELECT c.id FROM candidates c
            WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = c.person_a_id AND p.is_deleted = 0)
               OR NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = c.person_b_id AND p.is_deleted = 0)`;
          await conn.query(`DELETE m FROM messages m JOIN (${dirty}) d ON d.id = m.candidate_id`);
          await conn.query(
            `DELETE cc FROM candidate_consents cc JOIN (${dirty}) d ON d.id = cc.candidate_id`,
          );
          await conn.query(`DELETE c FROM candidates c JOIN (${dirty}) d ON d.id = c.id`);
        }),
    },
    {
      title: '孤儿分量（components）',
      before: await count(
        `SELECT COUNT(*) AS n FROM components c
          WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = c.person_id AND p.is_deleted = 0)`,
      ),
      run: () =>
        execute(
          `DELETE c FROM components c
            WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = c.person_id AND p.is_deleted = 0)`,
        ),
    },
    {
      title: '指向彻底不存在人物的身份对位',
      before: await count(
        `SELECT COUNT(*) AS n FROM identity_members m
          WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = m.person_id)`,
      ),
      run: () =>
        execute(
          `DELETE m FROM identity_members m
            WHERE NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = m.person_id)`,
        ),
    },
  ];

  let touched = 0;
  for (const p of plan) {
    if (p.before === 0) {
      console.log(`- ${p.title}: 0，跳过`);
      continue;
    }
    touched += 1;
    if (!APPLY) {
      console.log(`- ${p.title}: ${p.before} 行（预演，未执行）`);
      continue;
    }
    await p.run();
    console.log(`- ${p.title}: 已处理 ${p.before} 行`);
  }

  console.log(APPLY ? '\n清理完成，建议再跑一次 audit-data.ts 复查。' : `\n共 ${touched} 项待清理。`);
  process.exit(0);
}

void main();

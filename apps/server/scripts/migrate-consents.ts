/**
 * 迁移：协议同意留痕（user_consents 表 + login_tokens 待激活同意信息）。
 * 幂等，可重复执行。
 */
import { execute, query, pool } from '../src/db/pool.js';

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await query<{ Field: string }>(`SHOW COLUMNS FROM ${table}`);
  return rows.some((r) => r.Field === column);
}

async function main(): Promise<void> {
  const addColumns: Array<[string, string]> = [
    ['terms_version', 'VARCHAR(32) NULL'],
    ['privacy_version', 'VARCHAR(32) NULL'],
    ['accepted_ip', 'VARCHAR(64) NULL'],
  ];
  for (const [col, def] of addColumns) {
    if (await columnExists('login_tokens', col)) {
      console.log(`已存在，跳过：login_tokens.${col}`);
    } else {
      await execute(`ALTER TABLE login_tokens ADD COLUMN ${col} ${def}`);
      console.log(`已添加：login_tokens.${col}`);
    }
  }

  await execute(`
    CREATE TABLE IF NOT EXISTS user_consents (
      id CHAR(36) NOT NULL,
      user_id CHAR(36) NOT NULL,
      terms_version VARCHAR(32) NOT NULL,
      privacy_version VARCHAR(32) NOT NULL,
      accepted_at DATETIME NOT NULL,
      ip VARCHAR(64) NULL,
      PRIMARY KEY (id),
      KEY idx_user_consents_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8
  `);
  console.log('已确保表存在：user_consents');

  const cols = await query<{ Field: string; Type: string }>('SHOW COLUMNS FROM user_consents');
  console.log('user_consents 列：', cols.map((r) => `${r.Field}:${r.Type}`).join(', '));
}

main()
  .catch((e) => {
    console.error('迁移失败：', e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
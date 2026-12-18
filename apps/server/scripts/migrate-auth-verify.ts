/**
 * 迁移：login_tokens 增加 purpose / password_hash / display_name 三列。
 * 注册改为「邮件验证后再建号」需要临时存待激活的密码哈希与昵称。幂等，可重复执行。
 */
import { execute, query, pool } from '../src/db/pool.js';

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await query<{ Field: string }>(`SHOW COLUMNS FROM ${table}`);
  return rows.some((r) => r.Field === column);
}

async function addColumn(column: string, ddl: string): Promise<void> {
  if (await columnExists('login_tokens', column)) {
    console.log(`已存在，跳过：${column}`);
    return;
  }
  await execute(ddl);
  console.log(`已添加：${column}`);
}

async function main(): Promise<void> {
  await addColumn(
    'purpose',
    "ALTER TABLE login_tokens ADD COLUMN purpose VARCHAR(16) NOT NULL DEFAULT 'login'",
  );
  await addColumn(
    'password_hash',
    'ALTER TABLE login_tokens ADD COLUMN password_hash VARCHAR(191) NULL',
  );
  await addColumn(
    'display_name',
    'ALTER TABLE login_tokens ADD COLUMN display_name VARCHAR(64) NULL',
  );
  const rows = await query<{ Field: string; Type: string }>('SHOW COLUMNS FROM login_tokens');
  console.log('login_tokens 列：', rows.map((r) => `${r.Field}:${r.Type}`).join(', '));
}

main()
  .catch((e) => {
    console.error('迁移失败：', e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
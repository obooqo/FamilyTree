/**
 * 迁移：users 增加 pw_version（密码版本号），用于改密/重置后令旧会话失效。
 * 幂等，可重复执行。
 */
import { execute, query, pool } from '../src/db/pool.js';

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await query<{ Field: string }>(`SHOW COLUMNS FROM ${table}`);
  return rows.some((r) => r.Field === column);
}

async function main(): Promise<void> {
  if (await columnExists('users', 'pw_version')) {
    console.log('已存在，跳过：pw_version');
  } else {
    await execute('ALTER TABLE users ADD COLUMN pw_version INT NOT NULL DEFAULT 1');
    console.log('已添加：users.pw_version');
  }
  const rows = await query<{ Field: string; Type: string }>('SHOW COLUMNS FROM users');
  console.log('users 列：', rows.map((r) => `${r.Field}:${r.Type}`).join(', '));
}

main()
  .catch((e) => {
    console.error('迁移失败：', e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
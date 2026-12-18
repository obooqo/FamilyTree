/**
 * 迁移：persons 增加 photo_key（人物头像的存储键）。
 * 幂等，可重复执行。
 */
import { execute, query, pool } from '../src/db/pool.js';

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await query<{ Field: string }>(`SHOW COLUMNS FROM ${table}`);
  return rows.some((r) => r.Field === column);
}

async function main(): Promise<void> {
  if (await columnExists('persons', 'photo_key')) {
    console.log('已存在，跳过：photo_key');
  } else {
    await execute('ALTER TABLE persons ADD COLUMN photo_key VARCHAR(191) NULL');
    console.log('已添加：persons.photo_key');
  }
  const rows = await query<{ Field: string; Type: string }>('SHOW COLUMNS FROM persons');
  console.log('persons 列：', rows.map((r) => `${r.Field}:${r.Type}`).join(', '));
}

main()
  .catch((e) => {
    console.error('迁移失败：', e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
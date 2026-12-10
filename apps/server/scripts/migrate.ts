import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import mysql from 'mysql2/promise';
import { config } from '../src/config.js';

/**
 * 极简迁移器：按文件名顺序执行 sql/*.sql，用 schema_migrations 记录已执行项。
 * 不依赖任何迁移框架，确保在 MySQL 5.2 上行为可预期。
 */
const SQL_DIR = new URL('../sql/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

async function main(): Promise<void> {
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    charset: 'utf8',
    multipleStatements: true,
    connectTimeout: 10000,
  });

  await conn.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      name       VARCHAR(191) NOT NULL,
      applied_at DATETIME     NOT NULL,
      PRIMARY KEY (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8`,
  );

  const [appliedRows] = await conn.query('SELECT name FROM schema_migrations');
  const applied = new Set(
    (appliedRows as Array<{ name: string }>).map((r) => r.name),
  );

  const files = (await readdir(SQL_DIR)).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`跳过（已执行）: ${file}`);
      continue;
    }
    const sql = await readFile(join(SQL_DIR, file), 'utf8');
    console.log(`执行: ${file}`);
    await conn.query(sql);
    await conn.query(
      'INSERT INTO schema_migrations (name, applied_at) VALUES (?, UTC_TIMESTAMP())',
      [file],
    );
  }

  const [tables] = await conn.query('SHOW TABLES');
  console.log('当前表:', (tables as Array<Record<string, string>>).map((r) => Object.values(r)[0]).join(', '));

  await conn.end();
}

main().catch((e) => {
  console.error('迁移失败:', e.message);
  process.exit(1);
});

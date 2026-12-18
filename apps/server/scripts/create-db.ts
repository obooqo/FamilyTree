import mysql from 'mysql2/promise';
// 导入 config 会顺带加载 apps/server/.env（DB_HOST/DB_PORT/DB_USER/DB_PASSWORD）
import { config } from '../src/config.js';

/**
 * 新建独立数据库 genealogy。
 *
 * 目标服务器为 MySQL 5.2.0-falcon-alpha（2008 年前后的实验版本）：
 * - 无 utf8mb4，只能用 utf8（3 字节，覆盖 BMP 内汉字）
 * - 无 JSON 类型，JSON 一律存 TEXT
 * - 无 CTE、无生成列，世系遍历在应用层做
 * - InnoDB 可用，事务正常
 *
 * 连接参数全部来自环境变量（.env），源码不内置任何密码。
 */
const ADMIN = {
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  connectTimeout: 8000,
} as const;

const DB_NAME = config.db.database;

async function main(): Promise<void> {
  const conn = await mysql.createConnection(ADMIN);

  await conn.query(
    `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\`
     DEFAULT CHARACTER SET utf8 COLLATE utf8_general_ci`,
  );

  const [rows] = await conn.query(
    'SELECT SCHEMA_NAME AS n, DEFAULT_CHARACTER_SET_NAME AS cs FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
    [DB_NAME],
  );
  console.log('库已就绪:', JSON.stringify(rows));

  await conn.end();
}

main().catch((e) => {
  console.error('建库失败:', e.message);
  process.exit(1);
});
import mysql from 'mysql2/promise';
import { config } from '../config.js';

/**
 * MySQL 连接池。
 *
 * 目标库为 MySQL 5.2.0-falcon-alpha，因此：
 * - 显式指定 charset=utf8（无 utf8mb4）
 * - 关闭多语句（迁移器单独开启）
 * - 所有时间以 UTC DATETIME 存取
 */
export const pool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  charset: 'utf8',
  waitForConnections: true,
  connectionLimit: config.db.connectionLimit,
  connectTimeout: 10000,
  dateStrings: true,
});

/** 查询多行 */
export async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await pool.query(sql, params);
  return rows as T[];
}

/** 查询单行 */
export async function queryOne<T>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows.length > 0 ? (rows[0] ?? null) : null;
}

/** 执行写操作，返回影响行数 */
export async function execute(sql: string, params: unknown[] = []): Promise<number> {
  const [res] = await pool.query(sql, params);
  const header = res as { affectedRows?: number };
  return header.affectedRows ?? 0;
}

/**
 * 事务包装。
 * 5.2 的 InnoDB 事务已验证可用。
 */
export async function withTransaction<T>(
  fn: (conn: mysql.PoolConnection) => Promise<T>,
): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

/** 校验字符串可否安全存入 utf8（3 字节）列：拒绝 4 字节字符，避免静默丢字 */
export function assertStorable(value: string, field: string): void {
  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp > 0xffff) {
      throw new AppError(
        'UNSTORABLE_CHAR',
        `字段「${field}」包含字符「${ch}」(U+${cp.toString(16).toUpperCase()})，` +
          '当前数据库仅支持 utf8（3 字节），该字符无法存储。请改用同义字或标准写法。',
        400,
      );
    }
  }
}

/** 业务异常，带错误码与 HTTP 状态 */
export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

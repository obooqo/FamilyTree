/**
 * 从 backup.ts 产出的备份文件恢复到一个目标库（用于恢复演练或灾难重建）。
 *
 * 安全护栏：
 * - 恢复会 DROP 目标库再重建；不允许直接覆盖业务库，除非显式加 --allow-overwrite 且目标库与当前 DB_NAME 一致。
 * - 目标库名只允许字母数字下划线。
 * - 先校验 .sha256（若存在），再解压；恢复完逐表核对行数与备份一致，不一致退出码 1。
 *
 * 跑法（在 apps/server 下）：
 *   tsx scripts/restore-backup.ts <备份文件.json.gz> --target=genealogy_restore_test [--allow-overwrite]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import { config } from '../src/config.js';

interface TableDump {
  name: string;
  createSql: string | { type: 'Buffer'; data: number[] };
  columns: string[];
  rowCount: number;
}
interface BackupFile {
  format: string;
  database: string;
  serverVersion: string;
  createdAt: string;
  tables: TableDump[];
  data: Record<string, unknown[][]>;
}

function fail(msg: string): never {
  console.error('[restore] ' + msg);
  process.exit(1);
}

function decodeValue(v: unknown): unknown {
  if (v && typeof v === 'object' && (v as { __type?: string }).__type === 'buffer') {
    return Buffer.from(String((v as { b64: string }).b64), 'base64');
  }
  return v;
}

function q(name: string): string {
  return '`' + name.replace(/`/g, '``') + '`';
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const targetArg = args.find((a) => a.startsWith('--target='));
  const allowOverwrite = args.includes('--allow-overwrite');
  if (!file || !targetArg) fail('用法: tsx scripts/restore-backup.ts <备份文件.json.gz> --target=<库名> [--allow-overwrite]');
  const target = targetArg.slice('--target='.length);
  if (!/^[A-Za-z0-9_]+$/.test(target)) fail(`非法目标库名: ${target}`);
  if (target === config.db.database && !allowOverwrite) {
    fail(`拒绝直接覆盖业务库 ${target}；如确认要覆盖，请加 --allow-overwrite（会 DROP 整个库）`);
  }
  if (!fs.existsSync(file)) fail(`找不到备份文件: ${file}`);

  const raw = fs.readFileSync(file);
  const shaPath = file + '.sha256';
  if (fs.existsSync(shaPath)) {
    const expected = fs.readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
    const actual = crypto.createHash('sha256').update(raw).digest('hex');
    if (expected !== actual) fail(`校验和不匹配: 期望 ${expected}, 实际 ${actual}`);
    console.log('[restore] checksum OK');
  } else {
    console.log('[restore] 未找到 .sha256，跳过校验和');
  }

  const dump = JSON.parse(zlib.gunzipSync(raw).toString('utf8')) as BackupFile;
  if (dump.format !== 'familytree-backup-v1') fail(`未知备份格式: ${dump.format}`);
  console.log(`[restore] 备份来自 ${dump.database}，时间 ${dump.createdAt}，${dump.tables.length} 张表`);

  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    charset: 'utf8',
    dateStrings: true,
    multipleStatements: false,
    connectTimeout: 10000,
  });
  try {
    await conn.query(`DROP DATABASE IF EXISTS ${q(target)}`);
    await conn.query(`CREATE DATABASE ${q(target)} CHARACTER SET utf8`);
    await conn.query(`USE ${q(target)}`);
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    await conn.query('SET UNIQUE_CHECKS = 0');

    const CHUNK = 200;
    for (const t of dump.tables) {
      // 兼容早期备份：createSql 曾被序列化成 {type:'Buffer',data:[...]}
      const createSql = typeof t.createSql === 'string' ? t.createSql : Buffer.from(t.createSql.data).toString('utf8');
      if (!createSql) fail(`备份中表 ${t.name} 缺少建表语句`);
      await conn.query(createSql);
      const rows = dump.data[t.name] ?? [];
      if (rows.length > 0) {
        const cols = t.columns;
        // 兼容空表：备份时 columns 为空，只可能是没有行
        const colSql = cols.map(q).join(',');
        for (let i = 0; i < rows.length; i += CHUNK) {
          const slice = rows.slice(i, i + CHUNK).map((r) => r.map(decodeValue));
          await conn.query(`INSERT INTO ${q(t.name)} (${colSql}) VALUES ?`, [slice]);
        }
      }
    }
    await conn.query('SET UNIQUE_CHECKS = 1');
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');

    // 核对行数
    let mismatch = 0;
    for (const t of dump.tables) {
      const [r] = await conn.query(`SELECT COUNT(*) AS c FROM ${q(t.name)}`);
      const actual = Number((r as Array<{ c: number }>)[0]!.c);
      const ok = actual === t.rowCount;
      if (!ok) mismatch++;
      console.log(`[restore] ${ok ? 'OK ' : 'BAD'} ${t.name}: backup=${t.rowCount} restored=${actual}`);
    }
    console.log(`[restore] 完成: ${target}，${dump.tables.length} 张表，${mismatch} 张行数不一致`);
    if (mismatch > 0) fail('存在行数不一致，恢复结果不可信');
  } finally {
    await conn.end();
  }
}

main().catch((e) => {
  console.error('[restore] FAILED:', e);
  process.exit(1);
});
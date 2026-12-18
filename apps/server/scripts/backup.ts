/**
 * 每日逻辑备份（不依赖 mysqldump，纯 Node 导出 genealogy 全库为 gzip JSON）。
 *
 * 为什么要自己写：目标库是 MySQL 5.2.0-falcon-alpha（Windows），
 * 本机和服务器都没有可用的 mysqldump，且老版本 mysqldump 的选项差异大。
 * 读连接使用 REPEATABLE READ 一致性快照，多表之间行数据同一时间点。
 *
 * 跑法（在 apps/server 下）：
 *   tsx scripts/backup.ts
 *
 * 环境变量（均可选）：
 *   BACKUP_DIR           备份目录，默认 <仓库根>/backups
 *   BACKUP_MIRROR_DIR    异地/同步盘副本目录（如 OneDrive/坚果云同步目录），填了则把备份复制一份过去
 *   BACKUP_DAILY_DAYS    按天保留天数，默认 30
 *   BACKUP_MONTHLY_MONTHS 每月长期档保留月数，默认 12
 *
 * 产物：
 *   genealogy-YYYYMMDD-HHmmss.json.gz   + 同名 .sha256（全库）
 *   photos-YYYYMMDD-HHmmss.json.gz      + 同名 .sha256（PHOTO_DIR 下全部头像文件，含 key 与 base64）
 * 保留策略：
 *   最近 30 天的每日备份全部保留；超过 30 天的，每月只留最新一份（长期档，保留 12 个月）。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { config } from '../src/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const backupDir = process.env.BACKUP_DIR || path.join(repoRoot, 'backups');
const mirrorDir = process.env.BACKUP_MIRROR_DIR || '';
const dailyDays = Number(process.env.BACKUP_DAILY_DAYS || '30');
const monthlyMonths = Number(process.env.BACKUP_MONTHLY_MONTHS || '12');

interface TableDump {
  name: string;
  createSql: string;
  columns: string[];
  rowCount: number;
}

interface BackupFile {
  format: 'familytree-backup-v1';
  database: string;
  serverVersion: string;
  createdAt: string;
  tables: TableDump[];
  data: Record<string, unknown[][]>;
}

function log(msg: string): void {
  console.log(`[backup ${new Date().toISOString()}] ${msg}`);
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/** 序列化一行：Buffer 转 base64 标记，其余保持 JSON 原生类型（连接已开 dateStrings） */
function encodeRow(row: Record<string, unknown>, columns: string[]): unknown[] {
  return columns.map((c) => {
    const v = row[c];
    if (Buffer.isBuffer(v)) return { __type: 'buffer', b64: v.toString('base64') };
    if (typeof v === 'bigint') return v.toString();
    return v ?? null;
  });
}

async function dump(): Promise<BackupFile> {
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    charset: 'utf8',
    dateStrings: true,
    connectTimeout: 10000,
  });
  try {
    const [verRows] = await conn.query('SELECT VERSION() AS v');
    const serverVersion = String((verRows as Array<{ v: string }>)[0]?.v ?? 'unknown');

    await conn.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');

    const [tableRows] = await conn.query('SHOW TABLES');
    const names = (tableRows as Array<Record<string, string>>)
      .map((r) => Object.values(r)[0] as string)
      .sort();

    const tables: TableDump[] = [];
    const data: Record<string, unknown[][]> = {};
    for (const name of names) {
      const [[createRow]] = (await conn.query(`SHOW CREATE TABLE \`${name.replace(/`/g, '``')}\``)) as unknown as [
        Array<Record<string, unknown>>,
      ];
      // 5.2 服务端把建表语句按二进制字段返回，需转成字符串再写进 JSON
      const rawCreate = createRow['Create Table'] ?? Object.values(createRow ?? {})[1];
      const createSql = Buffer.isBuffer(rawCreate) ? rawCreate.toString('utf8') : String(rawCreate)
      const [rows] = await conn.query(`SELECT * FROM \`${name.replace(/`/g, '``')}\``);
      const list = rows as Array<Record<string, unknown>>;
      const columns = list.length > 0 ? Object.keys(list[0]!) : [];
      data[name] = list.map((r) => encodeRow(r, columns));
      tables.push({ name, createSql, columns, rowCount: list.length });
      log(`table ${name}: ${list.length} rows`);
    }
    await conn.query('COMMIT');
    return {
      format: 'familytree-backup-v1',
      database: config.db.database,
      serverVersion,
      createdAt: new Date().toISOString(),
      tables,
      data,
    };
  } finally {
    await conn.end();
  }
}

/** 收集头像目录下的全部文件（存储键相对 PHOTO_DIR，如 <treeId>/<personId>-<ts>.jpg） */
function collectPhotos(): Array<{ key: string; size: number; b64: string }> {
  const root = path.resolve(config.photoDir);
  const out: Array<{ key: string; size: number; b64: string }> = [];
  if (!fs.existsSync(root)) return out;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
        const buf = fs.readFileSync(abs);
        out.push({
          key: path.relative(root, abs).split(path.sep).join('/'),
          size: buf.length,
          b64: buf.toString('base64'),
        });
      }
    }
  };
  walk(root);
  out.sort((a, b) => a.key.localeCompare(b.key));
  return out;
}

interface PhotoBackup {
  format: 'familytree-photos-v1';
  createdAt: string;
  files: Array<{ key: string; size: number; b64: string }>;
}

function writeArchive(outPath: string, obj: unknown): { size: number; sha: string } {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'), { level: 6 });
  const tmpPath = outPath + '.tmp';
  fs.writeFileSync(tmpPath, gz);
  fs.renameSync(tmpPath, outPath);
  const sha = crypto.createHash('sha256').update(gz).digest('hex');
  fs.writeFileSync(outPath + '.sha256', sha + '\n');
  return { size: gz.length, sha };
}

/** 清理过期备份：最近 dailyDays 天全留；更早的每月留最新一份，保留 monthlyMonths 个月 */
function prune(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const re = /^(genealogy|photos)-(\d{4})(\d{2})(\d{2})-(\d{6})\.json\.gz(\.sha256)?$/;
  const backups = fs
    .readdirSync(dir)
    .filter((f) => re.test(f) && !f.endsWith('.sha256'))
    .map((f) => {
      const m = re.exec(f)!;
      const ts = Date.UTC(
        Number(m[2]),
        Number(m[3]) - 1,
        Number(m[4]),
        Number(m[5].slice(0, 2)),
        Number(m[5].slice(2, 4)),
        Number(m[5].slice(4, 6)),
      );
      return { file: f, ts, month: `${m[2]}-${m[3]}` };
    })
    .sort((a, b) => b.ts - a.ts);

  const now = Date.now();
  const keep = new Set<string>();
  const monthlyKept = new Set<string>();
  for (const b of backups) {
    const ageDays = (now - b.ts) / 86_400_000;
    if (ageDays <= dailyDays) {
      keep.add(b.file);
      continue;
    }
    const ageMonths = ageDays / 30.44;
    if (ageMonths <= monthlyMonths && !monthlyKept.has(b.month)) {
      monthlyKept.add(b.month);
      keep.add(b.file);
    }
  }
  const removed: string[] = [];
  for (const b of backups) {
    if (!keep.has(b.file)) {
      for (const suffix of ['', '.sha256']) {
        const p = path.join(dir, b.file + suffix);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
      removed.push(b.file);
    }
  }
  return removed;
}

async function main(): Promise<void> {
  fs.mkdirSync(backupDir, { recursive: true });
  const started = new Date();
  log(`start dump ${config.db.host}:${config.db.port}/${config.db.database}`);

  const dumpObj = await dump();
  const json = JSON.stringify(dumpObj);
  const gz = zlib.gzipSync(Buffer.from(json, 'utf8'), { level: 6 });

  const fileName = `genealogy-${stamp(started)}.json.gz`;
  const outPath = path.join(backupDir, fileName);
  const tmpPath = outPath + '.tmp';
  fs.writeFileSync(tmpPath, gz);
  fs.renameSync(tmpPath, outPath);
  const sha = crypto.createHash('sha256').update(gz).digest('hex');
  fs.writeFileSync(outPath + '.sha256', sha + '\n');

  const totalRows = dumpObj.tables.reduce((s, t) => s + t.rowCount, 0);
  log(`written ${outPath} (${(gz.length / 1024).toFixed(1)} KB, ${dumpObj.tables.length} tables, ${totalRows} rows, sha256=${sha.slice(0, 12)}…)`);

  // 头像图片单独打一个归档（与数据库备份同一时间戳），保证数据库 photo_key 与文件可一起恢复
  const photos = collectPhotos();
  const photoFileName = `photos-${stamp(started)}.json.gz`;
  const photoOutPath = path.join(backupDir, photoFileName);
  const photoArchive: PhotoBackup = {
    format: 'familytree-photos-v1',
    createdAt: new Date().toISOString(),
    files: photos,
  };
  const photoWritten = writeArchive(photoOutPath, photoArchive);
  log(
    `written ${photoOutPath} (${photos.length} photos, ${(photoWritten.size / 1024).toFixed(1)} KB, sha256=${photoWritten.sha.slice(0, 12)}…)`,
  );

  if (mirrorDir) {
    try {
      fs.mkdirSync(mirrorDir, { recursive: true });
      fs.copyFileSync(outPath, path.join(mirrorDir, fileName));
      fs.copyFileSync(outPath + '.sha256', path.join(mirrorDir, fileName + '.sha256'));
      fs.copyFileSync(photoOutPath, path.join(mirrorDir, photoFileName));
      fs.copyFileSync(photoOutPath + '.sha256', path.join(mirrorDir, photoFileName + '.sha256'));
      log(`mirrored to ${mirrorDir}`);
    } catch (e) {
      // 镜像失败不静默：返回非 0，方便计划任务发现
      console.error(`[backup] MIRROR FAILED: ${mirrorDir}: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  }

  const removed = prune(backupDir);
  if (mirrorDir && fs.existsSync(mirrorDir)) {
    // 镜像目录同步执行同一保留策略
    const removedMirror = prune(mirrorDir);
    if (removedMirror.length) log(`mirror pruned ${removedMirror.length} old backup(s)`);
  }
  log(`pruned ${removed.length} old backup(s)`);
}

main().catch((e) => {
  console.error('[backup] FAILED:', e);
  process.exit(1);
});
/**
 * 从 backup.ts 产出的 photos-*.json.gz 恢复头像文件到指定目录（恢复演练或灾难重建）。
 *
 * 跑法（在 apps/server 下）：
 *   tsx scripts/restore-photos.ts <photos-备份文件.json.gz> --out=<目标PHOTO_DIR>
 * 默认目标目录为当前 config.photoDir。会先校验同名 .sha256（存在时）。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { config } from '../src/config.js';

interface PhotoArchive {
  format: string;
  createdAt: string;
  files: Array<{ key: string; size: number; b64: string }>;
}

function fail(msg: string): never {
  console.error('[restore-photos] ' + msg);
  process.exit(1);
}

function safeKey(outDir: string, key: string): string {
  if (!key || key.startsWith('/') || key.includes('\\') || key.includes('..')) {
    fail(`非法存储键: ${key}`);
  }
  const root = path.resolve(outDir);
  const abs = path.resolve(root, key);
  if (!abs.startsWith(root + path.sep)) fail(`存储键越界: ${key}`);
  return abs;
}

function main(): void {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const outArg = args.find((a) => a.startsWith('--out='));
  if (!file) fail('用法: tsx scripts/restore-photos.ts <photos-备份文件.json.gz> [--out=<目录>]');
  if (!fs.existsSync(file)) fail(`找不到备份文件: ${file}`);
  const outDir = outArg ? outArg.slice('--out='.length) : config.photoDir;

  const raw = fs.readFileSync(file);
  const shaPath = file + '.sha256';
  if (fs.existsSync(shaPath)) {
    const expected = fs.readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
    const actual = crypto.createHash('sha256').update(raw).digest('hex');
    if (expected !== actual) fail(`校验和不匹配: 期望 ${expected}, 实际 ${actual}`);
    console.log('[restore-photos] checksum OK');
  } else {
    console.log('[restore-photos] 未找到 .sha256，跳过校验和');
  }

  const archive = JSON.parse(zlib.gunzipSync(raw).toString('utf8')) as PhotoArchive;
  if (archive.format !== 'familytree-photos-v1') fail(`未知备份格式: ${archive.format}`);
  fs.mkdirSync(outDir, { recursive: true });
  let restored = 0;
  for (const f of archive.files) {
    const abs = safeKey(outDir, f.key);
    const bytes = Buffer.from(f.b64, 'base64');
    if (bytes.length !== f.size) fail(`文件大小不一致: ${f.key}`);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = abs + '.tmp';
    fs.writeFileSync(tmp, bytes, { mode: 0o600 });
    fs.renameSync(tmp, abs);
    restored += 1;
  }
  console.log(`[restore-photos] 完成：恢复 ${restored} 个头像文件到 ${outDir}（归档时间 ${archive.createdAt}）`);
}

main();
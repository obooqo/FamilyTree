/**
 * 人物头像存储（本地磁盘驱动，后续可换成对象存储而不动业务代码）。
 *
 * 目录规则：<PHOTO_DIR>/<treeId>/<personId>-<version>.jpg
 * - 按「树 → 人」分类，避免单目录堆几万文件，也方便按树导出/清理；
 * - 文件名带版本号，换照片就换 URL，不怕浏览器旧缓存；
 * - DB 只存相对存储键 photo_key，不存二进制。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { AppError } from '../db/pool.js';

export const PHOTO_SIZE = 240;
/** 240×240 JPEG 质量 0.88 通常 10–40KB，上限给足也不超过 300KB */
export const MAX_PHOTO_BYTES = 300 * 1024;

function rootDir(): string {
  return path.resolve(config.photoDir);
}

/** 存储键只允许「uuid/uuid-时间戳.jpg」这种安全相对路径，防目录穿越 */
function isSafeKey(key: string): boolean {
  return /^[A-Za-z0-9-]{8,64}\/[A-Za-z0-9-]{8,64}-\d{13}\.jpg$/.test(key);
}

function safeKeyOrThrow(key: string): string {
  if (!isSafeKey(key)) throw new AppError('INVALID_PHOTO_KEY', '照片存储键非法', 400);
  const abs = path.resolve(rootDir(), key);
  const root = rootDir() + path.sep;
  if (!abs.startsWith(root)) throw new AppError('INVALID_PHOTO_KEY', '照片存储键非法', 400);
  return abs;
}

/** 校验 base64 数据是否为合法 240×240 JPEG，返回图片字节 */
export function parseAvatarDataUrl(dataUrl: unknown): Buffer {
  if (typeof dataUrl !== 'string') {
    throw new AppError('INVALID_PHOTO', '缺少图片数据', 400);
  }
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) {
    throw new AppError('INVALID_PHOTO', '图片格式只支持 240×240 的 JPEG', 400);
  }
  let buf: Buffer;
  try {
    buf = Buffer.from(m[1]!, 'base64');
  } catch {
    throw new AppError('INVALID_PHOTO', '图片数据解码失败', 400);
  }
  if (buf.length < 100 || buf.length > MAX_PHOTO_BYTES) {
    throw new AppError('INVALID_PHOTO', '图片大小超出限制', 400);
  }
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    throw new AppError('INVALID_PHOTO', '图片不是合法的 JPEG', 400);
  }
  if (buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) {
    throw new AppError('INVALID_PHOTO', '图片数据不完整', 400);
  }
  const dims = readJpegDimensions(buf);
  if (!dims || dims.width !== PHOTO_SIZE || dims.height !== PHOTO_SIZE) {
    throw new AppError('INVALID_PHOTO', `图片分辨率必须为 ${PHOTO_SIZE}×${PHOTO_SIZE}`, 400);
  }
  return buf;
}

/** 扫描 JPEG 的 SOF 段读宽高（不依赖任何图像库） */
function readJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 3 < buf.length) {
    if (buf[i] !== 0xff) return null;
    // 跳过填充 0xFF
    while (i < buf.length && buf[i] === 0xff) i += 1;
    if (i >= buf.length) return null;
    const marker = buf[i]!;
    i += 1;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 1 >= buf.length) return null;
    const len = buf.readUInt16BE(i);
    if (len < 2 || i + len > buf.length) return null;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (len < 7) return null;
      const height = buf.readUInt16BE(i + 3);
      const width = buf.readUInt16BE(i + 5);
      return { width, height };
    }
    i += len;
  }
  return null;
}

/** 保存头像字节，返回新的存储键 */
export async function saveAvatar(treeId: string, personId: string, bytes: Buffer): Promise<string> {
  const key = `${treeId}/${personId}-${Date.now()}.jpg`;
  const abs = safeKeyOrThrow(key);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  const tmp = abs + '.tmp';
  await fs.writeFile(tmp, bytes, { mode: 0o600 });
  await fs.rename(tmp, abs);
  return key;
}

/** 读取头像；文件不存在或键非法返回 null */
export async function readAvatar(key: string | null): Promise<Buffer | null> {
  if (!key || !isSafeKey(key)) return null;
  try {
    return await fs.readFile(safeKeyOrThrow(key));
  } catch {
    return null;
  }
}

/** 删除头像文件（忽略不存在/失败，避免影响主流程） */
export async function deleteAvatar(key: string | null): Promise<void> {
  if (!key || !isSafeKey(key)) return;
  try {
    await fs.unlink(safeKeyOrThrow(key));
  } catch {
    /* 文件已不在：无需处理 */
  }
}

/**
 * 把来源人物的头像复制一份到目标树/目标人物名下（物理复制，独立文件）。
 * 不共享同一个 photo_key：之后任意一方换/删头像只影响自己的文件，不会误删对方的图。
 * 来源没有头像（或文件丢失）返回 null。
 */
export async function copyAvatar(
  sourceKey: string | null,
  targetTreeId: string,
  targetPersonId: string,
): Promise<string | null> {
  const bytes = await readAvatar(sourceKey);
  if (!bytes) return null;
  return saveAvatar(targetTreeId, targetPersonId, bytes);
}

/** 删除某棵族谱的全部头像文件目录（注销账号/清理整棵树时使用；目录非法则忽略） */
export async function deleteTreePhotos(treeId: string): Promise<void> {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(treeId)) return;
  const root = rootDir();
  const abs = path.resolve(root, treeId);
  if (!abs.startsWith(root + path.sep)) return;
  try {
    await fs.rm(abs, { recursive: true, force: true });
  } catch {
    /* 目录不存在或删除失败都不影响主流程 */
  }
}

/** 对外 URL：版本参数保证换图后不复用旧缓存 */
export function photoUrlOf(personId: string, key: string | null): string | null {
  if (!key) return null;
  return `${config.apiPrefix}/persons/${personId}/photo?v=${encodeURIComponent(key)}`;
}
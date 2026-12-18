import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

/** 生成 UUID v4 */
export function newId(): string {
  return randomUUID();
}

/** 生成 URL 安全的随机 token */
export function newToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** SHA-256 十六进制摘要，用于 token 落库 */
export function sha256(input: string): string {
  return createHmac('sha256', 'hash').update(input).digest('hex');
}

/** UTC 时间字符串（DATETIME 格式），统一使用，避免时区漂移 */
export function utcNow(offsetMinutes = 0): string {
  const d = new Date(Date.now() + offsetMinutes * 60_000);
  const p = (n: number): string => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
  );
}

interface SessionPayload {
  uid: string;
  exp: number;
  /** 密码版本号：改密/重置密码后 +1，旧会话立即失效 */
  pv: number;
}

/** 签发 session token：payload.signature（HMAC-SHA256） */
export function signSession(userId: string, pwVersion: number, ttlHours = 24 * 7): string {
  const payload: SessionPayload = {
    uid: userId,
    exp: Date.now() + ttlHours * 3600_000,
    pv: pwVersion,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', config.sessionSecret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

/** 校验 session token；返回 userId 与签发时的密码版本，或 null */
export function verifySession(token: string): { userId: string; pwVersion: number } | null {
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return null;
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);

  const expected = createHmac('sha256', config.sessionSecret)
    .update(body)
    .digest('base64url');

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (typeof payload.uid !== 'string' || typeof payload.exp !== 'number') return null;
    if (typeof payload.pv !== 'number' || !Number.isInteger(payload.pv)) return null;
    if (payload.exp < Date.now()) return null;
    return { userId: payload.uid, pwVersion: payload.pv };
  } catch {
    return null;
  }
}

/** 简单邮箱格式校验 */
export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 191;
}

/**
 * 密码哈希：scrypt + 随机盐，存成 `scrypt$salt$hash` 单列。
 * 用 node 内置 scrypt，不引第三方库；比 sha256 抗暴力破解。
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

/** 校验密码；用 timingSafeEqual 避免按字节比较带来的时间侧信道 */
export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1]!;
  const expected = Buffer.from(parts[2]!, 'hex');
  if (expected.length === 0) return false;
  const actual = scryptSync(password, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

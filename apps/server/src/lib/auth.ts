import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { verifySession } from '../lib/crypto.js';
import { getUserById } from '../services/auth-service.js';
import type { UserRow } from '../services/auth-service.js';
import { AppError } from '../db/pool.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: UserRow;
  }
}

export const SESSION_COOKIE = 'ft_session';

/** 从 cookie 中解析 session token */
function readSessionToken(req: FastifyRequest): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === SESSION_COOKIE) {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
}

/** 解析并挂载当前用户（不强制登录）；密码版本不匹配的旧会话视为未登录 */
export async function attachUser(req: FastifyRequest): Promise<void> {
  const token = readSessionToken(req);
  if (!token) return;
  const session = verifySession(token);
  if (!session) return;
  const user = await getUserById(session.userId);
  if (user && user.pw_version === session.pwVersion) req.user = user;
}

/** 强制登录，未登录抛 401 */
export async function requireUser(req: FastifyRequest): Promise<UserRow> {
  if (!req.user) {
    throw new AppError('UNAUTHORIZED', '请先登录', 401);
  }
  return req.user;
}

/** 写入 session cookie */
/** session cookie 的公共属性；走 https 时补 Secure */
function cookieAttrs(): string {
  return `Path=/; HttpOnly; SameSite=Lax${config.cookieSecure ? '; Secure' : ''}`;
}

export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.header(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieAttrs()}; Max-Age=${
      7 * 24 * 3600
    }`,
  );
}

/** 清除 session cookie */
export function clearSessionCookie(reply: FastifyReply): void {
  reply.header('Set-Cookie', `${SESSION_COOKIE}=; ${cookieAttrs()}; Max-Age=0`);
}

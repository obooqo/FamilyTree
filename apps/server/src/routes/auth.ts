import type { FastifyPluginAsync } from 'fastify';
import { AppError } from '../db/pool.js';
import {
  clearSessionCookie,
  requireUser,
  setSessionCookie,
} from '../lib/auth.js';
import {
  loginWithPassword,
  registerWithPassword,
  requestMagicLink,
  verifyMagicLink,
} from '../services/auth-service.js';

export const authRoutes: FastifyPluginAsync = async (app) => {
  /** 注册：邮箱 + 密码，建号即登录 */
  app.post<{ Body: { email?: string; password?: string; displayName?: string } }>(
    '/auth/register',
    async (req, reply) => {
      const { userId, email, displayName, session } = await registerWithPassword(
        req.body?.email ?? '',
        req.body?.password ?? '',
        req.body?.displayName,
        req.ip,
      );
      setSessionCookie(reply, session);
      reply.code(201);
      return { ok: true, user: { id: userId, email, displayName } };
    },
  );

  /** 登录：邮箱 + 密码 */
  app.post<{ Body: { email?: string; password?: string } }>(
    '/auth/login',
    async (req, reply) => {
      const { userId, email, displayName, session } = await loginWithPassword(
        req.body?.email ?? '',
        req.body?.password ?? '',
        req.ip,
      );
      setSessionCookie(reply, session);
      return { ok: true, user: { id: userId, email, displayName } };
    },
  );

  /** 申请登录链接 */
  app.post<{ Body: { email?: string } }>('/auth/magic-link', async (req) => {
    const email = req.body?.email ?? '';
    const result = await requestMagicLink(email, req.ip);
    return result;
  });

  /**
   * 校验链接并建立会话。
   * 浏览器直接点击邮件链接时为 GET，因此同时支持 GET 与 POST。
   */
  const verify = async (
    rawToken: string,
    reply: import('fastify').FastifyReply,
  ) => {
    const { session, email } = await verifyMagicLink(rawToken);
    setSessionCookie(reply, session);
    return { ok: true, email };
  };

  app.get<{ Querystring: { token?: string } }>('/auth/verify', async (req, reply) => {
    const token = req.query.token ?? '';
    if (!token) throw new AppError('MISSING_TOKEN', '缺少登录令牌', 400);
    await verify(token, reply);
    // 浏览器点击场景：登录后跳回前端
    return reply.redirect('/?login=ok');
  });

  app.post<{ Body: { token?: string } }>('/auth/verify', async (req, reply) => {
    return verify(req.body?.token ?? '', reply);
  });

  /** 当前登录用户 */
  app.get('/auth/me', async (req) => {
    const user = await requireUser(req);
    return { id: user.id, email: user.email, displayName: user.display_name };
  });

  /** 退出登录 */
  app.post('/auth/logout', async (_req, reply) => {
    clearSessionCookie(reply);
    return { ok: true };
  });
};

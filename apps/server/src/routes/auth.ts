import type { FastifyPluginAsync } from 'fastify';
import { AppError } from '../db/pool.js';
import {
  clearSessionCookie,
  requireUser,
  setSessionCookie,
} from '../lib/auth.js';
import {
  changePassword,
  loginWithPassword,
  registerWithPassword,
  requestMagicLink,
  requestPasswordReset,
  resetPassword,
  verifyMagicLink,
} from '../services/auth-service.js';

export const authRoutes: FastifyPluginAsync = async (app) => {
  /** 注册：邮箱 + 密码；先往邮箱发验证链接，点链接后才真正建号并登录 */
  app.post<{ Body: { email?: string; password?: string; displayName?: string; agree?: boolean } }>(
    '/auth/register',
    async (req, reply) => {
      const result = await registerWithPassword(
        req.body?.email ?? '',
        req.body?.password ?? '',
        req.body?.displayName,
        req.body?.agree === true,
        req.ip,
      );
      reply.code(202);
      return result;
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
  app.post<{ Body: { email?: string; agree?: boolean } }>('/auth/magic-link', async (req) => {
    const email = req.body?.email ?? '';
    const result = await requestMagicLink(email, req.body?.agree === true, req.ip);
    return result;
  });

  /** 忘记密码：发一次性重置链接（邮箱未注册也回 sent=true，不暴露账号是否存在） */
  app.post<{ Body: { email?: string } }>('/auth/forgot-password', async (req) => {
    return requestPasswordReset(req.body?.email ?? '', req.ip);
  });

  /** 凭邮件里的重置令牌设置新密码；成功后直接登录（其他旧会话全部失效） */
  app.post<{ Body: { token?: string; password?: string } }>(
    '/auth/reset-password',
    async (req, reply) => {
      const { userId, email, displayName, session } = await resetPassword(
        req.body?.token ?? '',
        req.body?.password ?? '',
      );
      setSessionCookie(reply, session);
      return { ok: true, user: { id: userId, email, displayName } };
    },
  );

  /** 已登录改密：验当前密码 → 设新密码；其他设备立即下线，当前设备换发新会话 */
  app.post<{ Body: { currentPassword?: string; newPassword?: string } }>(
    '/auth/change-password',
    async (req, reply) => {
      const user = await requireUser(req);
      const { userId, email, displayName, session } = await changePassword(
        user.id,
        req.body?.currentPassword ?? '',
        req.body?.newPassword ?? '',
      );
      setSessionCookie(reply, session);
      return { ok: true, user: { id: userId, email, displayName } };
    },
  );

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

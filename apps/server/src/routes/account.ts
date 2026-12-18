import type { FastifyPluginAsync } from 'fastify';
import { clearSessionCookie, requireUser } from '../lib/auth.js';
import { deleteAccount, exportAccountData, exportFileName } from '../services/account-service.js';

export const accountRoutes: FastifyPluginAsync = async (app) => {
  /** 导出当前账号下的全部数据（JSON 下载） */
  app.get('/account/export', async (req, reply) => {
    const user = await requireUser(req);
    const data = await exportAccountData(user.id);
    reply.header('Content-Disposition', `attachment; filename="${exportFileName()}"`);
    reply.type('application/json; charset=utf-8');
    return reply.send(JSON.stringify(data, null, 2));
  });

  /** 注销当前账号：需确认词；有密码的账号还需输入当前密码 */
  app.post<{ Body: { password?: string; confirmText?: string } }>(
    '/account/delete',
    async (req, reply) => {
      const user = await requireUser(req);
      const result = await deleteAccount(
        user.id,
        req.body?.password ?? '',
        req.body?.confirmText ?? '',
      );
      clearSessionCookie(reply);
      return result;
    },
  );
};
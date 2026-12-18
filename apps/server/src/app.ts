import Fastify from 'fastify';
import cors from '@fastify/cors';
import { AppError } from './db/pool.js';
import { attachUser } from './lib/auth.js';
import { config } from './config.js';
import { authRoutes } from './routes/auth.js';
import { accountRoutes } from './routes/account.js';
import { healthRoutes } from './routes/health.js';
import { matchingRoutes } from './routes/matching.js';
import { personRoutes } from './routes/persons.js';
import { relationRoutes } from './routes/relations.js';
import { shareRoutes } from './routes/share.js';
import { treeRoutes } from './routes/trees.js';
import { treeLinkRoutes } from './routes/tree-links.js';

/** 构建 Fastify 应用（不监听端口，便于测试与启动分离） */
export async function buildApp() {
  const app = Fastify({ logger: false });

  // 允许多个前端域名；localhost 与 127.0.0.1 视为同一站点，两者访问都不该被拦
  const allowOrigins = new Set<string>();
  for (const o of config.webOrigins) {
    allowOrigins.add(o);
    allowOrigins.add(o.includes('localhost') ? o.replace('localhost', '127.0.0.1') : o);
    allowOrigins.add(o.includes('127.0.0.1') ? o.replace('127.0.0.1', 'localhost') : o);
  }

  await app.register(cors, {
    origin: (origin, cb) => {
      // 无 Origin 头（同源请求、服务端调用、curl）直接放行
      if (!origin) {
        cb(null, true);
        return;
      }
      cb(null, allowOrigins.has(origin));
    },
    credentials: true,
  });

  /**
   * 宽容的 JSON 解析：允许 Content-Type 为 application/json 但 body 为空。
   * 浏览器端不带参数的 POST 常出现这种请求，不应报 500。
   */
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (_req, body, done) => {
      const text = typeof body === 'string' ? body.trim() : '';
      if (text === '') {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(text) as unknown);
      } catch (e) {
        const err = new Error('请求体不是合法 JSON') as Error & { statusCode?: number };
        err.statusCode = 400;
        done(err, undefined);
      }
    },
  );

  // 统一挂载当前用户
  app.addHook('onRequest', async (req) => {
    await attachUser(req);
  });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ error: error.code, message: error.message });
    }
    const e = error as { code?: string; statusCode?: number; message?: string };
    if (e.code === 'INVALID_NAME' || e.code === 'INVALID_CITY' || e.code === 'INVALID_BIRTH_YEAR' ||
        e.code === 'INVALID_BIRTH_MONTH' || e.code === 'INVALID_GENDER' || e.code === 'UNSTORABLE_CHAR' ||
        e.code === 'INVALID_TITLE' || e.code === 'SELF_RELATION' || e.code === 'INVALID_KIND' ||
        e.code === 'SELF_LINK') {
      return reply.code(e.statusCode ?? 400).send({ error: e.code, message: e.message });
    }
    if (e.statusCode === 404) {
      return reply.code(404).send({ error: e.code ?? 'NOT_FOUND', message: e.message });
    }
    if (e.statusCode === 403) {
      return reply.code(403).send({ error: e.code ?? 'FORBIDDEN', message: e.message });
    }
    if (typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send({
        error: e.code ?? 'BAD_REQUEST',
        message: e.message ?? '请求参数有误',
      });
    }
    app.log.error(error);
    console.error('[500]', error);
    return reply.code(500).send({ error: 'INTERNAL', message: '服务内部错误' });
  });

  await app.register(healthRoutes);
  await app.register(authRoutes, { prefix: config.apiPrefix });
  await app.register(accountRoutes, { prefix: config.apiPrefix });
  await app.register(treeRoutes, { prefix: config.apiPrefix });
  await app.register(personRoutes, { prefix: config.apiPrefix });
  await app.register(relationRoutes, { prefix: config.apiPrefix });
  await app.register(matchingRoutes, { prefix: config.apiPrefix });
  await app.register(treeLinkRoutes, { prefix: config.apiPrefix });
  // 只读分享：匿名可访问，路由内部只返回公开投影
  await app.register(shareRoutes, { prefix: config.apiPrefix });

  return app;
}

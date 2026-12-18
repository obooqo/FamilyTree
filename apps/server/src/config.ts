/** 集中读取环境配置，提供本地开发默认值 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 有 .env 就加载（Node 20.12+ 内置，不引额外依赖）；已存在的环境变量优先
try {
  process.loadEnvFile(new URL('../.env', import.meta.url));
} catch {
  /* 没有 .env 文件时全部走下面的默认值 */
}

function env(key: string, fallback: string): string {
  const v = process.env[key];
  return v === undefined || v === '' ? fallback : v;
}

/**
 * 允许的前端来源。WEB_ORIGINS 用逗号分隔可写多个域名，
 * 第一个同时作为拼接登录链接、判断"是否本地"的基准地址。
 * 兼容旧的单值 WEB_ORIGIN。
 */
const webOrigins = env('WEB_ORIGINS', env('WEB_ORIGIN', 'http://localhost:5183'))
  .split(',')
  .map((s) => s.trim())
  .filter((s) => s.length > 0);

/** 生产环境：必须显式 NODE_ENV=production；不设按本地开发处理 */
const isProduction = process.env.NODE_ENV === 'production';

export const config = {
  isProduction,
  db: {
    host: env('DB_HOST', '192.168.199.202'),
    port: Number(env('DB_PORT', '6603')),
    user: env('DB_USER', 'root'),
    /** 不在源码里写默认密码：必须在 .env 或环境变量里给 DB_PASSWORD */
    password: env('DB_PASSWORD', ''),
    database: env('DB_NAME', 'genealogy'),
    connectionLimit: Number(env('DB_POOL', '10')),
  },
  redisUrl: env('REDIS_URL', ''),
  host: env('HOST', '0.0.0.0'),
  port: Number(env('PORT', '3000')),
  webOrigin: webOrigins[0] ?? 'http://localhost:5183',
  /** 全部允许的来源，用于 CORS */
  webOrigins,
  /**
   * session cookie 是否带 Secure。
   * 生产环境强制带上（即使误配了 http 来源）；本地开发按第一个来源判断，可用 COOKIE_SECURE 显式覆盖。
   */
  cookieSecure: isProduction
    ? true
    : process.env.COOKIE_SECURE === 'true'
      ? true
      : process.env.COOKIE_SECURE === 'false'
        ? false
        : (webOrigins[0] ?? '').startsWith('https://'),
  /** session 签名密钥，生产必须覆盖 */
  sessionSecret: env('SESSION_SECRET', 'dev-only-secret-change-me'),
  /** 魔法链接有效期（分钟） */
  magicLinkTtlMinutes: Number(env('MAGIC_LINK_TTL_MINUTES', '15')),
  /** 网站外部基础地址等见下；人物照片存储根目录（不在公开静态目录内） */
  photoDir: env(
    'PHOTO_DIR',
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../storage/photos'),
  ),
  /** 系统根地址，用于拼接魔法链接 */
  publicBaseUrl: env('PUBLIC_BASE_URL', 'http://localhost:3000'),
  /** 对外服务端 API 前缀 */
  apiPrefix: '/api',
  /**
   * 发信配置。host 与 user 都填了才走真实 SMTP，否则退回开发模式（打印链接）。
   * 465 用 secure；587 用 secure=false + STARTTLS。
   */
  smtp: {
    host: env('SMTP_HOST', ''),
    port: Number(env('SMTP_PORT', '465')),
    secure: env('SMTP_SECURE', 'true') === 'true',
    user: env('SMTP_USER', ''),
    pass: env('SMTP_PASS', ''),
    from: env('SMTP_FROM', 'FamilyTree 族谱 <familytree@b-tree.cn>'),
  },
  /** 同一邮箱 / 同一 IP 申请登录链接的限流窗口 */
  magicLinkRateLimit: {
    perEmail: Number(env('MAGIC_LINK_PER_EMAIL', '3')),
    perIp: Number(env('MAGIC_LINK_PER_IP', '10')),
    windowMinutes: Number(env('MAGIC_LINK_WINDOW_MINUTES', '10')),
  },
} as const;

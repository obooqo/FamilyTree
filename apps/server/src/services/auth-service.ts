import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { execute, queryOne, AppError, assertStorable } from '../db/pool.js';
import {
  hashPassword,
  isValidEmail,
  newId,
  newToken,
  sha256,
  signSession,
  utcNow,
  verifyPassword,
} from '../lib/crypto.js';
import { hit, retryAfterSeconds } from '../lib/rate-limit.js';

export interface UserRow {
  id: string;
  email: string;
  display_name: string | null;
  created_at: string;
}

/**
 * 发信适配层。
 *
 * 配了 SMTP_HOST / SMTP_USER 就走真实 SMTP；否则退回开发模式：
 * 不真发信，把链接打印到服务端日志并回传给前端（便于本地联调）。
 */
interface Mailer {
  send(email: string, link: string): Promise<void>;
}

const devMailer: Mailer = {
  async send(email, link) {
    console.log('\n===== 魔法链接（开发模式未真实发信）=====');
    console.log(`收件人: ${email}`);
    console.log(`链接:   ${link}`);
    console.log('========================================\n');
  },
};

function buildMailer(): Mailer {
  const { host, port, secure, user, pass, from } = config.smtp;
  if (!host || !user) return devMailer;

  const transport = nodemailer.createTransport({
    host,
    port,
    secure,
    // 587 明文端口配 STARTTLS；465 已是 SSL
    requireTLS: !secure,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  return {
    async send(email, link) {
      const minutes = config.magicLinkTtlMinutes;
      await transport.sendMail({
        from,
        to: email,
        subject: '登录 FamilyTree 族谱',
        text: [
          '点下面的链接登录 FamilyTree 族谱：',
          '',
          link,
          '',
          `链接 ${minutes} 分钟内有效，只能用一次。`,
          '如果这不是你本人操作，忽略这封邮件即可，不会有任何影响。',
        ].join('\n'),
        html: `
<div style="font-family:-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1e293b">
  <h1 style="font-size:18px;margin:0 0 8px">登录 FamilyTree 族谱</h1>
  <p style="font-size:14px;color:#475569;margin:0 0 24px">点下面的按钮即可登录，首次登录会自动创建账号。</p>
  <a href="${link}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;font-size:14px;padding:10px 22px;border-radius:6px">进入我的族谱</a>
  <p style="font-size:12px;color:#64748b;margin:24px 0 0;line-height:1.7">
    链接 ${minutes} 分钟内有效，且只能用一次。<br>
    按钮点不开时，把下面这行复制到浏览器：<br>
    <span style="word-break:break-all;color:#2563eb">${link}</span>
  </p>
  <p style="font-size:12px;color:#94a3b8;margin:20px 0 0">如果这不是你本人操作，忽略这封邮件即可。</p>
</div>`,
      });
    },
  };
}

export const mailer: Mailer = buildMailer();

/**
 * 申请魔法链接。
 * 同一邮箱已有未过期未消费的令牌时，直接复用（避免邮件轰炸）。
 */
export async function requestMagicLink(
  rawEmail: string,
  ip?: string,
): Promise<{ sent: boolean; devLink?: string }> {
  const email = rawEmail.trim().toLowerCase();
  if (!isValidEmail(email)) {
    throw new AppError('INVALID_EMAIL', '邮箱格式不正确', 400);
  }

  // 限流：邮箱 3 次 / IP 10 次，窗口默认 10 分钟
  const { perEmail, perIp, windowMinutes } = config.magicLinkRateLimit;
  const windowMs = windowMinutes * 60_000;
  const emailKey = `ml:email:${email}`;
  if (!hit(emailKey, perEmail, windowMs)) {
    const s = retryAfterSeconds(emailKey);
    throw new AppError(
      'RATE_LIMITED',
      `申请太频繁，请 ${Math.ceil(s / 60)} 分钟后再试`,
      429,
    );
  }
  if (ip) {
    const ipKey = `ml:ip:${ip}`;
    if (!hit(ipKey, perIp, windowMs)) {
      const s = retryAfterSeconds(ipKey);
      throw new AppError(
        'RATE_LIMITED',
        `请求太频繁，请 ${Math.ceil(s / 60)} 分钟后再试`,
        429,
      );
    }
  }

  const now = utcNow();
  const existing = await queryOne<{ token_hash: string; expires_at: string }>(
    `SELECT token_hash, expires_at FROM login_tokens
     WHERE email = ? AND consumed_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC LIMIT 1`,
    [email, now],
  );

  let rawToken: string;
  let tokenHash: string;

  if (existing) {
    // 复用未过期令牌：无法回推明文，因此重新签发一枚并作废旧记录
    rawToken = newToken();
    tokenHash = sha256(rawToken);
    await execute('DELETE FROM login_tokens WHERE email = ? AND consumed_at IS NULL', [email]);
  } else {
    rawToken = newToken();
    tokenHash = sha256(rawToken);
  }

  const tokenId = newId();
  await execute(
    `INSERT INTO login_tokens (id, email, token_hash, expires_at, consumed_at, created_at)
     VALUES (?, ?, ?, ?, NULL, ?)`,
    [
      tokenId,
      email,
      tokenHash,
      utcNow(config.magicLinkTtlMinutes),
      utcNow(),
    ],
  );

  // 指向前端而非 API：点开链接就是网页本身，由前端读取 ?token= 完成登录。
  // 直连 /api/auth/verify 是 POST，在地址栏打开会 404。
  const link = `${config.webOrigin}/?token=${encodeURIComponent(rawToken)}`;

  try {
    await mailer.send(email, link);
  } catch (e) {
    // 发不出去就把这枚令牌作废，别让用户拿到一个已经"发出"却没送达的链接
    await execute('DELETE FROM login_tokens WHERE id = ?', [tokenId]);
    console.error('[mail] 发送失败:', (e as Error).message);
    throw new AppError('MAIL_FAILED', '登录邮件发送失败，请稍后再试', 502);
  }

  const isLocal =
    config.webOrigin.includes('localhost') || config.webOrigin.includes('127.0.0.1');

  return {
    sent: true,
    // 只在本地开发时把链接回传给前端，方便直接把流程走通
    devLink: isLocal ? link : undefined,
  };
}

/**
 * 校验魔法链接令牌并登录。
 * 令牌一次性：消费后立即标记 consumed_at。
 */
export async function verifyMagicLink(
  rawToken: string,
): Promise<{ userId: string; email: string; session: string }> {
  if (!rawToken) {
    throw new AppError('MISSING_TOKEN', '缺少登录令牌', 400);
  }

  const tokenHash = sha256(rawToken);
  const now = utcNow();

  const row = await queryOne<{ id: string; email: string; expires_at: string; consumed_at: string | null }>(
    `SELECT id, email, expires_at, consumed_at FROM login_tokens
     WHERE token_hash = ? ORDER BY created_at DESC LIMIT 1`,
    [tokenHash],
  );

  if (!row) {
    throw new AppError('INVALID_TOKEN', '链接无效或已被使用', 401);
  }
  if (row.consumed_at !== null) {
    throw new AppError('TOKEN_CONSUMED', '该链接已使用，请重新申请', 401);
  }
  if (row.expires_at <= now) {
    throw new AppError('TOKEN_EXPIRED', '链接已过期，请重新申请', 401);
  }

  await execute('UPDATE login_tokens SET consumed_at = ? WHERE id = ?', [now, row.id]);

  const user = await findOrCreateUser(row.email);
  const session = signSession(user.id);

  return { userId: user.id, email: user.email, session };
}

/** 按邮箱查找或创建用户 */
export async function findOrCreateUser(email: string): Promise<UserRow> {
  const existing = await queryOne<UserRow>(
    'SELECT id, email, display_name, created_at FROM users WHERE email = ?',
    [email],
  );
  if (existing) return existing;

  const id = newId();
  await execute(
    'INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, NULL, ?)',
    [id, email, utcNow()],
  );
  return { id, email, display_name: null, created_at: utcNow() };
}

/** 按 id 取用户 */
export async function getUserById(userId: string): Promise<UserRow | null> {
  return queryOne<UserRow>(
    'SELECT id, email, display_name, created_at FROM users WHERE id = ?',
    [userId],
  );
}

const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;

interface CredentialRow extends UserRow {
  password_hash: string | null;
}

/**
 * 注册：邮箱 + 密码，注册完直接是登录态。
 *
 * 如果这个邮箱之前只是用魔法链接进来过（库里有行、但没设密码），
 * 允许直接设密码认领，避免"同一邮箱两个账号"。
 */
export async function registerWithPassword(
  rawEmail: string,
  rawPassword: string,
  rawDisplayName?: string,
  ip?: string,
): Promise<{ userId: string; email: string; displayName: string | null; session: string }> {
  const email = (rawEmail ?? '').trim().toLowerCase();
  const password = rawPassword ?? '';

  if (!isValidEmail(email)) {
    throw new AppError('INVALID_EMAIL', '邮箱格式不正确', 400);
  }
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    throw new AppError(
      'WEAK_PASSWORD',
      `密码长度需在 ${PASSWORD_MIN}-${PASSWORD_MAX} 位之间`,
      400,
    );
  }

  // 防批量刷号
  if (ip && !hit(`reg:ip:${ip}`, 20, 10 * 60_000)) {
    const s = retryAfterSeconds(`reg:ip:${ip}`);
    throw new AppError('RATE_LIMITED', `注册太频繁，请 ${Math.ceil(s / 60)} 分钟后再试`, 429);
  }

  let displayName = (rawDisplayName ?? '').trim();
  if (displayName.length > 64) {
    throw new AppError('INVALID_NAME', '昵称不超过 64 字', 400);
  }
  if (displayName) assertStorable(displayName, '昵称');
  else displayName = '';

  const existing = await queryOne<CredentialRow>(
    'SELECT id, email, display_name, created_at, password_hash FROM users WHERE email = ?',
    [email],
  );
  if (existing?.password_hash) {
    throw new AppError('EMAIL_TAKEN', '这个邮箱已经注册过了，直接登录即可', 409);
  }

  const passwordHash = hashPassword(password);
  let userId: string;
  let finalName: string | null;

  if (existing) {
    // 邮箱链接登录过但没密码：认领这个账号
    await execute(
      `UPDATE users SET password_hash = ?, display_name = COALESCE(?, display_name) WHERE id = ?`,
      [passwordHash, displayName || null, existing.id],
    );
    userId = existing.id;
    finalName = displayName || existing.display_name;
  } else {
    userId = newId();
    await execute(
      `INSERT INTO users (id, email, display_name, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [userId, email, displayName || null, passwordHash, utcNow()],
    );
    finalName = displayName || null;
  }

  return { userId, email, displayName: finalName, session: signSession(userId) };
}

/** 登录：邮箱 + 密码。失败一律同一句提示，不给账号探测留口子 */
export async function loginWithPassword(
  rawEmail: string,
  rawPassword: string,
  ip?: string,
): Promise<{ userId: string; email: string; displayName: string | null; session: string }> {
  const email = (rawEmail ?? '').trim().toLowerCase();
  const password = rawPassword ?? '';

  const emailKey = `login:email:${email}`;
  if (!hit(emailKey, 8, 10 * 60_000)) {
    const s = retryAfterSeconds(emailKey);
    throw new AppError('RATE_LIMITED', `尝试次数过多，请 ${Math.ceil(s / 60)} 分钟后再试`, 429);
  }
  if (ip && !hit(`login:ip:${ip}`, 30, 10 * 60_000)) {
    const s = retryAfterSeconds(`login:ip:${ip}`);
    throw new AppError('RATE_LIMITED', `尝试次数过多，请 ${Math.ceil(s / 60)} 分钟后再试`, 429);
  }

  if (!isValidEmail(email) || password.length === 0) {
    throw new AppError('INVALID_CREDENTIALS', '邮箱或密码不正确', 401);
  }

  const row = await queryOne<CredentialRow>(
    'SELECT id, email, display_name, created_at, password_hash FROM users WHERE email = ?',
    [email],
  );
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new AppError('INVALID_CREDENTIALS', '邮箱或密码不正确', 401);
  }

  return {
    userId: row.id,
    email: row.email,
    displayName: row.display_name,
    session: signSession(row.id),
  };
}

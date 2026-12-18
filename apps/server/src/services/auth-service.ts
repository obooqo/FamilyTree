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
import { PRIVACY_VERSION, TERMS_VERSION } from '../legal.js';

export interface UserRow {
  id: string;
  email: string;
  display_name: string | null;
  created_at: string;
  /** 密码版本号：改密/重置后 +1，旧 session 立即失效 */
  pw_version: number;
}

/**
 * 发信适配层。
 *
 * 配了 SMTP_HOST / SMTP_USER 就走真实 SMTP；否则退回开发模式：
 * 不真发信，把链接打印到服务端日志并回传给前端（便于本地联调）。
 */
type MailKind = 'login' | 'register' | 'reset';

interface Mailer {
  send(email: string, link: string, kind: MailKind): Promise<void>;
}

const devMailer: Mailer = {
  async send(email, link, kind) {
    const label = kind === 'register' ? '注册验证' : kind === 'reset' ? '重置密码' : '魔法登录';
    console.log(`\n===== ${label}链接（开发模式未真实发信）=====`);
    console.log(`收件人: ${email}`);
    console.log(`链接:   ${link}`);
    console.log('==========================================================\n');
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
    async send(email, link, kind) {
      const minutes = config.magicLinkTtlMinutes;
      const copy =
        kind === 'register'
          ? {
              title: '完成 FamilyTree 族谱注册',
              lead: '点下面的链接完成注册并登录：',
              intro: '点下面的按钮即可完成注册并登录，这个邮箱就是你的账号。',
              button: '完成注册',
            }
          : kind === 'reset'
            ? {
                title: '重置 FamilyTree 族谱密码',
                lead: '点下面的链接设置新密码：',
                intro: '点下面的按钮即可设置新密码。如果这不是你本人操作，忽略这封邮件，密码不会变。',
                button: '设置新密码',
              }
            : {
                title: '登录 FamilyTree 族谱',
                lead: '点下面的链接登录 FamilyTree 族谱：',
                intro: '点下面的按钮即可登录，首次登录会自动创建账号。',
                button: '进入我的族谱',
              };
      const { title, lead, intro, button } = copy;
      await transport.sendMail({
        from,
        to: email,
        subject: title,
        text: [
          lead,
          '',
          link,
          '',
          `链接 ${minutes} 分钟内有效，只能用一次。`,
          '如果这不是你本人操作，忽略这封邮件即可，不会有任何影响。',
        ].join('\n'),
        html: `
<div style="font-family:-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1e293b">
  <h1 style="font-size:18px;margin:0 0 8px">${title}</h1>
  <p style="font-size:14px;color:#475569;margin:0 0 24px">${intro}</p>
  <a href="${link}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;font-size:14px;padding:10px 22px;border-radius:6px">${button}</a>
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

/** 记录一次协议同意（版本 + 时间 + IP），留作合规凭证 */
async function recordConsent(
  userId: string,
  termsVersion: string | null | undefined,
  privacyVersion: string | null | undefined,
  ip: string | null | undefined,
): Promise<void> {
  await execute(
    `INSERT INTO user_consents (id, user_id, terms_version, privacy_version, accepted_at, ip)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [newId(), userId, termsVersion || TERMS_VERSION, privacyVersion || PRIVACY_VERSION, utcNow(), ip || null],
  );
}

function requireAgreement(agree: boolean): void {
  if (!agree) {
    throw new AppError('CONSENT_REQUIRED', '请先阅读并同意《用户协议》和《隐私政策》', 400);
  }
}

/**
 * 申请魔法链接。
 * 同一邮箱已有未过期未消费的令牌时，直接复用（避免邮件轰炸）。
 */
export async function requestMagicLink(
  rawEmail: string,
  agree: boolean,
  ip?: string,
): Promise<{ sent: boolean; devLink?: string }> {
  const email = rawEmail.trim().toLowerCase();
  if (!isValidEmail(email)) {
    throw new AppError('INVALID_EMAIL', '邮箱格式不正确', 400);
  }
  requireAgreement(agree);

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
     WHERE email = ? AND purpose = 'login' AND consumed_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC LIMIT 1`,
    [email, now],
  );

  let rawToken: string;
  let tokenHash: string;

  if (existing) {
    // 复用未过期令牌：无法回推明文，因此重新签发一枚并作废旧记录
    rawToken = newToken();
    tokenHash = sha256(rawToken);
    await execute("DELETE FROM login_tokens WHERE email = ? AND purpose = 'login' AND consumed_at IS NULL", [email]);
  } else {
    rawToken = newToken();
    tokenHash = sha256(rawToken);
  }

  const tokenId = newId();
  await execute(
    `INSERT INTO login_tokens (id, email, token_hash, purpose, password_hash, display_name, terms_version, privacy_version, accepted_ip, expires_at, consumed_at, created_at)
     VALUES (?, ?, ?, 'login', NULL, NULL, ?, ?, ?, ?, NULL, ?)`,
    [
      tokenId,
      email,
      tokenHash,
      TERMS_VERSION,
      PRIVACY_VERSION,
      ip || null,
      utcNow(config.magicLinkTtlMinutes),
      utcNow(),
    ],
  );

  // 指向前端而非 API：点开链接就是网页本身，由前端读取 ?token= 完成登录。
  // 直连 /api/auth/verify 是 POST，在地址栏打开会 404。
  const link = `${config.webOrigin}/?token=${encodeURIComponent(rawToken)}`;

  try {
    await mailer.send(email, link, 'login');
  } catch (e) {
    // 发不出去就把这枚令牌作废，别让用户拿到一个已经"发出"却没送达的链接
    await execute('DELETE FROM login_tokens WHERE id = ?', [tokenId]);
    console.error('[mail] 发送失败:', (e as Error).message);
    throw new AppError('MAIL_FAILED', '登录邮件发送失败，请稍后再试', 502);
  }

  return {
    sent: true,
    // 仅本地开发时回传：必须不是生产环境（NODE_ENV=production 一律不回传），且 WEB_ORIGIN 指向本机
    devLink: allowDevLink() ? link : undefined,
  };
}

/**
 * 是否允许把链接直接回传给前端（跳过真实邮件）。
 * 生产环境永远不允许，即使 WEB_ORIGIN 被误配成 localhost。
 */
function allowDevLink(): boolean {
  if (config.isProduction) return false;
  return (
    config.webOrigin.includes('localhost') || config.webOrigin.includes('127.0.0.1')
  );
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

  const row = await queryOne<{
    id: string;
    email: string;
    purpose: string;
    password_hash: string | null;
    display_name: string | null;
    terms_version: string | null;
    privacy_version: string | null;
    accepted_ip: string | null;
    expires_at: string;
    consumed_at: string | null;
  }>(
    `SELECT id, email, purpose, password_hash, display_name, terms_version, privacy_version, accepted_ip, expires_at, consumed_at
     FROM login_tokens WHERE token_hash = ? ORDER BY created_at DESC LIMIT 1`,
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
  // 重置密码令牌不能当登录链接用；注册/登录令牌各归各的入口
  if (row.purpose !== 'login' && row.purpose !== 'register') {
    throw new AppError('INVALID_TOKEN', '链接无效或已被使用', 401);
  }

  // 原子消费：只有第一次 UPDATE 能命中 consumed_at IS NULL，并发点两次也只会成功一次
  const consumed = await execute(
    'UPDATE login_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
    [now, row.id],
  );
  if (consumed === 0) {
    throw new AppError('TOKEN_CONSUMED', '该链接已使用，请重新申请', 401);
  }

  if (row.purpose === 'register') {
    const user = await activatePendingRegistration(row.email, row.password_hash, row.display_name, {
      termsVersion: row.terms_version,
      privacyVersion: row.privacy_version,
      ip: row.accepted_ip,
    });
    return { userId: user.id, email: user.email, session: signSession(user.id, user.pw_version) };
  }

  const user = await findOrCreateUser(row.email);
  await recordConsent(user.id, row.terms_version, row.privacy_version, row.accepted_ip);
  const session = signSession(user.id, user.pw_version);

  return { userId: user.id, email: user.email, session };
}

/**
 * 完成注册：验证链接证明邮箱是本人在用，此时才落库密码。
 * 注册待激活期间 users 表里不会出现这个邮箱，别人无法抢先「认领」。
 */
async function activatePendingRegistration(
  email: string,
  pendingPasswordHash: string | null,
  pendingDisplayName: string | null,
  pendingConsent: { termsVersion: string | null; privacyVersion: string | null; ip: string | null },
): Promise<UserRow> {
  const existing = await queryOne<CredentialRow>(
    'SELECT id, email, display_name, created_at, pw_version, password_hash FROM users WHERE email = ?',
    [email],
  );
  if (existing?.password_hash) {
    // 同一邮箱的另一封注册邮件先到先得，后点的这封不再改密码
    throw new AppError('EMAIL_TAKEN', '这个邮箱已完成注册，请直接登录', 409);
  }
  if (!pendingPasswordHash) {
    throw new AppError('INVALID_TOKEN', '注册链接无效，请重新注册', 400);
  }

  if (existing) {
    // 之前只用邮箱链接登录过、还没设密码：验证通过后补上密码和昵称
    await execute(
      'UPDATE users SET password_hash = ?, display_name = COALESCE(?, display_name), pw_version = pw_version + 1 WHERE id = ?',
      [pendingPasswordHash, pendingDisplayName || null, existing.id],
    );
    await recordConsent(existing.id, pendingConsent.termsVersion, pendingConsent.privacyVersion, pendingConsent.ip);
    const fresh = await queryOne<UserRow>(
      'SELECT id, email, display_name, created_at, pw_version FROM users WHERE id = ?',
      [existing.id],
    );
    if (!fresh) throw new AppError('NOT_FOUND', '账号不存在', 404);
    return fresh;
  }

  const id = newId();
  await execute(
    `INSERT INTO users (id, email, display_name, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, email, pendingDisplayName || null, pendingPasswordHash, utcNow()],
  );
  await recordConsent(id, pendingConsent.termsVersion, pendingConsent.privacyVersion, pendingConsent.ip);
  return { id, email, display_name: pendingDisplayName || null, created_at: utcNow(), pw_version: 1 };
}

/** 按邮箱查找或创建用户 */
export async function findOrCreateUser(email: string): Promise<UserRow> {
  const existing = await queryOne<UserRow>(
    'SELECT id, email, display_name, created_at, pw_version FROM users WHERE email = ?',
    [email],
  );
  if (existing) return existing;

  const id = newId();
  await execute(
    'INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, NULL, ?)',
    [id, email, utcNow()],
  );
  return { id, email, display_name: null, created_at: utcNow(), pw_version: 1 };
}

/** 按 id 取用户 */
export async function getUserById(userId: string): Promise<UserRow | null> {
  return queryOne<UserRow>(
    'SELECT id, email, display_name, created_at, pw_version FROM users WHERE id = ?',
    [userId],
  );
}

const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;

interface CredentialRow extends UserRow {
  password_hash: string | null;
}

/**
 * 注册：邮箱 + 密码。
 *
 * 注册不再当场建号，也不允许直接给已有账号设密码：先往这个邮箱发一封验证链接，
 * 点开链接（证明邮箱确实是本人的）之后才真正创建账号 / 为无密码的老账号补上密码并登录。
 * 这样别人光知道邮箱既不能抢先注册，也不能「认领」只用链接登录过的账号。
 */
export async function registerWithPassword(
  rawEmail: string,
  rawPassword: string,
  rawDisplayName: string | undefined,
  agree: boolean,
  ip?: string,
): Promise<{ pending: true; sent: true; devLink?: string }> {
  const email = (rawEmail ?? '').trim().toLowerCase();
  const password = rawPassword ?? '';

  if (!isValidEmail(email)) {
    throw new AppError('INVALID_EMAIL', '邮箱格式不正确', 400);
  }
  requireAgreement(agree);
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
  // 防向同一邮箱反复发注册邮件（邮件轰炸）
  if (!hit(`reg:email:${email}`, 3, 10 * 60_000)) {
    const s = retryAfterSeconds(`reg:email:${email}`);
    throw new AppError('RATE_LIMITED', `该邮箱申请注册太频繁，请 ${Math.ceil(s / 60)} 分钟后再试`, 429);
  }

  let displayName = (rawDisplayName ?? '').trim();
  if (displayName.length > 64) {
    throw new AppError('INVALID_NAME', '昵称不超过 64 字', 400);
  }
  if (displayName) assertStorable(displayName, '昵称');
  else displayName = '';

  // 已有密码的账号：不重新注册，直接去登录
  const existingWithPassword = await queryOne<{ id: string }>(
    "SELECT id FROM users WHERE email = ? AND password_hash IS NOT NULL AND password_hash <> ''",
    [email],
  );
  if (existingWithPassword) {
    throw new AppError('EMAIL_TAKEN', '这个邮箱已经注册过了，直接登录即可', 409);
  }

  const rawToken = newToken();
  const tokenHash = sha256(rawToken);
  const tokenId = newId();

  // 同一邮箱旧的未用注册链接作废，只认最新这封
  await execute("DELETE FROM login_tokens WHERE email = ? AND purpose = 'register' AND consumed_at IS NULL", [email]);
  await execute(
    `INSERT INTO login_tokens (id, email, token_hash, purpose, password_hash, display_name, terms_version, privacy_version, accepted_ip, expires_at, consumed_at, created_at)
     VALUES (?, ?, ?, 'register', ?, ?, ?, ?, ?, ?, NULL, ?)`,
    [
      tokenId,
      email,
      tokenHash,
      hashPassword(password),
      displayName || null,
      TERMS_VERSION,
      PRIVACY_VERSION,
      ip || null,
      utcNow(config.magicLinkTtlMinutes),
      utcNow(),
    ],
  );

  const link = `${config.webOrigin}/?token=${encodeURIComponent(rawToken)}`;

  try {
    await mailer.send(email, link, 'register');
  } catch (e) {
    await execute('DELETE FROM login_tokens WHERE id = ?', [tokenId]);
    console.error('[mail] 发送失败:', (e as Error).message);
    throw new AppError('MAIL_FAILED', '注册验证邮件发送失败，请稍后再试', 502);
  }

  return {
    pending: true,
    sent: true,
    devLink: allowDevLink() ? link : undefined,
  };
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
    'SELECT id, email, display_name, created_at, pw_version, password_hash FROM users WHERE email = ?',
    [email],
  );
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new AppError('INVALID_CREDENTIALS', '邮箱或密码不正确', 401);
  }

  return {
    userId: row.id,
    email: row.email,
    displayName: row.display_name,
    session: signSession(row.id, row.pw_version),
  };
}

/** 忘记密码：往邮箱发一次性重置链接。邮箱未注册也返回 sent=true，不给账号探测留口子 */
export async function requestPasswordReset(
  rawEmail: string,
  ip?: string,
): Promise<{ sent: true; devLink?: string }> {
  const email = (rawEmail ?? '').trim().toLowerCase();
  if (!isValidEmail(email)) {
    throw new AppError('INVALID_EMAIL', '邮箱格式不正确', 400);
  }

  if (!hit(`fp:email:${email}`, 3, 10 * 60_000)) {
    const s = retryAfterSeconds(`fp:email:${email}`);
    throw new AppError('RATE_LIMITED', `申请太频繁，请 ${Math.ceil(s / 60)} 分钟后再试`, 429);
  }
  if (ip && !hit(`fp:ip:${ip}`, 10, 10 * 60_000)) {
    const s = retryAfterSeconds(`fp:ip:${ip}`);
    throw new AppError('RATE_LIMITED', `请求太频繁，请 ${Math.ceil(s / 60)} 分钟后再试`, 429);
  }

  const user = await queryOne<{ id: string }>('SELECT id FROM users WHERE email = ?', [email]);
  if (!user) {
    return { sent: true };
  }

  const rawToken = newToken();
  const tokenHash = sha256(rawToken);
  const tokenId = newId();
  // 同一邮箱只认最新一封重置邮件
  await execute("DELETE FROM login_tokens WHERE email = ? AND purpose = 'reset_password' AND consumed_at IS NULL", [email]);
  await execute(
    `INSERT INTO login_tokens (id, email, token_hash, purpose, password_hash, display_name, expires_at, consumed_at, created_at)
     VALUES (?, ?, ?, 'reset_password', NULL, NULL, ?, NULL, ?)`,
    [tokenId, email, tokenHash, utcNow(config.magicLinkTtlMinutes), utcNow()],
  );

  const link = `${config.webOrigin}/?reset=${encodeURIComponent(rawToken)}`;
  try {
    await mailer.send(email, link, 'reset');
  } catch (e) {
    await execute('DELETE FROM login_tokens WHERE id = ?', [tokenId]);
    console.error('[mail] 发送失败:', (e as Error).message);
    throw new AppError('MAIL_FAILED', '重置密码邮件发送失败，请稍后再试', 502);
  }

  return { sent: true, devLink: allowDevLink() ? link : undefined };
}

/**
 * 重置密码：凭邮件里的一次性令牌设置新密码。
 * 令牌一次性、原子消费；改密后密码版本 +1，旧会话全部失效；本次直接返回新会话。
 */
export async function resetPassword(
  rawToken: string,
  rawPassword: string,
): Promise<{ userId: string; email: string; displayName: string | null; session: string }> {
  if (!rawToken) {
    throw new AppError('MISSING_TOKEN', '缺少重置令牌', 400);
  }
  const password = rawPassword ?? '';
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    throw new AppError(
      'WEAK_PASSWORD',
      `密码长度需在 ${PASSWORD_MIN}-${PASSWORD_MAX} 位之间`,
      400,
    );
  }

  const now = utcNow();
  const row = await queryOne<{
    id: string;
    email: string;
    purpose: string;
    expires_at: string;
    consumed_at: string | null;
  }>(
    `SELECT id, email, purpose, expires_at, consumed_at
     FROM login_tokens WHERE token_hash = ? ORDER BY created_at DESC LIMIT 1`,
    [sha256(rawToken)],
  );
  if (!row || row.purpose !== 'reset_password') {
    throw new AppError('INVALID_TOKEN', '链接无效或已被使用', 401);
  }
  if (row.consumed_at !== null) {
    throw new AppError('TOKEN_CONSUMED', '该链接已使用，请重新申请', 401);
  }
  if (row.expires_at <= now) {
    throw new AppError('TOKEN_EXPIRED', '链接已过期，请重新申请', 401);
  }

  const consumed = await execute(
    'UPDATE login_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
    [now, row.id],
  );
  if (consumed === 0) {
    throw new AppError('TOKEN_CONSUMED', '该链接已使用，请重新申请', 401);
  }

  const user = await queryOne<CredentialRow>(
    'SELECT id, email, display_name, created_at, pw_version, password_hash FROM users WHERE email = ?',
    [row.email],
  );
  if (!user) {
    throw new AppError('INVALID_TOKEN', '链接无效或已被使用', 401);
  }

  await execute(
    'UPDATE users SET password_hash = ?, pw_version = pw_version + 1 WHERE id = ?',
    [hashPassword(password), user.id],
  );
  return {
    userId: user.id,
    email: user.email,
    displayName: user.display_name,
    session: signSession(user.id, user.pw_version + 1),
  };
}

/**
 * 已登录改密：校验当前密码（无密码的老账号可跳过）→ 设新密码。
 * 密码版本 +1，其他设备的旧会话立即失效；返回新会话给当前设备续上。
 */
export async function changePassword(
  userId: string,
  rawCurrentPassword: string,
  rawNewPassword: string,
): Promise<{ userId: string; email: string; displayName: string | null; session: string }> {
  const newPassword = rawNewPassword ?? '';
  if (!hit(`pw:user:${userId}`, 10, 10 * 60_000)) {
    const s = retryAfterSeconds(`pw:user:${userId}`);
    throw new AppError('RATE_LIMITED', `操作太频繁，请 ${Math.ceil(s / 60)} 分钟后再试`, 429);
  }
  if (newPassword.length < PASSWORD_MIN || newPassword.length > PASSWORD_MAX) {
    throw new AppError(
      'WEAK_PASSWORD',
      `密码长度需在 ${PASSWORD_MIN}-${PASSWORD_MAX} 位之间`,
      400,
    );
  }

  const row = await queryOne<CredentialRow>(
    'SELECT id, email, display_name, created_at, pw_version, password_hash FROM users WHERE id = ?',
    [userId],
  );
  if (!row) {
    throw new AppError('NOT_FOUND', '账号不存在', 404);
  }
  if (row.password_hash && !verifyPassword(rawCurrentPassword ?? '', row.password_hash)) {
    throw new AppError('INVALID_CURRENT_PASSWORD', '当前密码不正确', 400);
  }

  await execute(
    'UPDATE users SET password_hash = ?, pw_version = pw_version + 1 WHERE id = ?',
    [hashPassword(newPassword), userId],
  );
  return {
    userId: row.id,
    email: row.email,
    displayName: row.display_name,
    session: signSession(row.id, row.pw_version + 1),
  };
}

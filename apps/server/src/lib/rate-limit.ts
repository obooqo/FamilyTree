/**
 * 极简固定窗口限流：内存计数，够单机用。
 * 多机部署时换成 Redis（config.redisUrl 已预留）。
 */
interface Bucket {
  n: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

function sweep(now: number): void {
  if (buckets.size < 5000) return;
  for (const [k, b] of buckets) {
    if (b.resetAt <= now) buckets.delete(k);
  }
}

/** 记一次请求；超限返回 false */
export function hit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  sweep(now);
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { n: 1, resetAt: now + windowMs });
    return true;
  }
  if (b.n >= limit) return false;
  b.n += 1;
  return true;
}

/** 还有多少秒解锁（用于提示） */
export function retryAfterSeconds(key: string): number {
  const b = buckets.get(key);
  if (!b) return 0;
  return Math.max(0, Math.ceil((b.resetAt - Date.now()) / 1000));
}

/** 成功发信后清空该键的计数（避免用户正常重试被误伤） */
export function reset(key: string): void {
  buckets.delete(key);
}

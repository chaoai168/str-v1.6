/**
 * In-memory sliding-window brute-force limiter for `/api/auth/login`.
 * Blocks after 5 failed attempts for the same (IP, email) pair or 15 failed attempts from a single IP
 * within a 15-minute window, and resets immediately upon successful login.
 */

const WINDOW_MS = 15 * 60_000;
const MAX_PAIR_ATTEMPTS = 5;
const MAX_IP_ATTEMPTS = 15;
const MAX_TRACKED_KEYS = 2000;

interface AttemptBucket {
  timestamps: number[];
}

const globalForRateLimit = globalThis as unknown as {
  __strLoginAttempts?: Map<string, AttemptBucket>;
};

function getStore(): Map<string, AttemptBucket> {
  if (!globalForRateLimit.__strLoginAttempts) {
    globalForRateLimit.__strLoginAttempts = new Map<string, AttemptBucket>();
  }
  return globalForRateLimit.__strLoginAttempts;
}

function pruneBucket(timestamps: number[], nowMs: number): number[] {
  const cutoff = nowMs - WINDOW_MS;
  return timestamps.filter((t) => t > cutoff);
}

function pruneStoreIfOversized(store: Map<string, AttemptBucket>, nowMs: number): void {
  if (store.size < MAX_TRACKED_KEYS) return;
  for (const [key, bucket] of store.entries()) {
    const fresh = pruneBucket(bucket.timestamps, nowMs);
    if (fresh.length === 0) store.delete(key);
    else bucket.timestamps = fresh;
  }
  // If still oversized, drop oldest entries
  while (store.size >= MAX_TRACKED_KEYS) {
    const firstKey = store.keys().next().value;
    if (firstKey === undefined) break;
    store.delete(firstKey);
  }
}

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff) return xff;
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'unknown';
}

export function checkLoginRateLimit(
  ip: string,
  email: string,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSec: number } {
  const store = getStore();
  const cleanIp = (ip || 'unknown').trim().toLowerCase();
  const cleanEmail = (email || '').trim().toLowerCase();
  const pairKey = `pair:${cleanIp}:${cleanEmail}`;
  const ipKey = `ip:${cleanIp}`;

  const evaluate = (key: string, limit: number): number => {
    const bucket = store.get(key);
    if (!bucket) return 0;
    const fresh = pruneBucket(bucket.timestamps, nowMs);
    if (fresh.length === 0) {
      store.delete(key);
      return 0;
    }
    bucket.timestamps = fresh;
    if (fresh.length >= limit) {
      const oldestInWindow = fresh[0];
      return Math.max(1, Math.ceil((oldestInWindow + WINDOW_MS - nowMs) / 1000));
    }
    return 0;
  };

  const retrySec = Math.max(evaluate(pairKey, MAX_PAIR_ATTEMPTS), evaluate(ipKey, MAX_IP_ATTEMPTS));
  return { allowed: retrySec === 0, retryAfterSec: retrySec };
}

export function recordLoginFailure(ip: string, email: string, nowMs = Date.now()): void {
  const store = getStore();
  pruneStoreIfOversized(store, nowMs);
  const cleanIp = (ip || 'unknown').trim().toLowerCase();
  const cleanEmail = (email || '').trim().toLowerCase();

  for (const key of [`pair:${cleanIp}:${cleanEmail}`, `ip:${cleanIp}`]) {
    const existing = store.get(key);
    const fresh = existing ? pruneBucket(existing.timestamps, nowMs) : [];
    fresh.push(nowMs);
    store.set(key, { timestamps: fresh });
  }
}

export function clearLoginFailures(ip: string, email: string): void {
  const store = getStore();
  const cleanIp = (ip || 'unknown').trim().toLowerCase();
  const cleanEmail = (email || '').trim().toLowerCase();
  store.delete(`pair:${cleanIp}:${cleanEmail}`);
}

export function resetLoginRateLimitStoreForTests(): void {
  getStore().clear();
}

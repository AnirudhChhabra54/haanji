/**
 * Sliding-window rate limiter, in memory. Each server instance counts on its own, so with several
 * instances the real limit is higher. That is enough to stop runaway loops and brute force. What
 * costs money or fills the database (chat, voice, demo accounts) uses `limitShared` in ./http.ts.
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private sweepAt = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts the request. Returns 0 to allow it, or the seconds to wait. */
  take(key: string): number {
    const now = this.now();
    this.sweep(now);
    const recent = (this.hits.get(key) ?? []).filter((at) => at > now - this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return Math.max(1, Math.ceil((recent[0]! + this.windowMs - now) / 1000));
    }
    recent.push(now);
    this.hits.set(key, recent);
    return 0;
  }

  private sweep(now: number): void {
    if (now < this.sweepAt) return;
    this.sweepAt = now + this.windowMs;
    for (const [key, times] of this.hits) {
      if ((times.at(-1) ?? 0) <= now - this.windowMs) this.hits.delete(key);
    }
  }
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const evalTokenLimiter = new RateLimiter(120, MINUTE);
/** Passwords are hashed with scrypt, which is slow on purpose. */
export const authLimiter = new RateLimiter(30, MINUTE);
/** A grader can run many isolated users from one address, so the limit per address is high. */
export const mcpIpLimiter = new RateLimiter(3000, MINUTE);
export const mcpTokenLimiter = new RateLimiter(600, MINUTE);

const DEFAULT_DAILY_CHATS = 500;
/** Chat messages a day for the whole deployment: the ceiling on model costs. */
export function dailyChatCap(env: Record<string, string | undefined> = process.env): number {
  const text = env.DAILY_CHAT_CAP?.trim();
  return text && /^\d+$/.test(text) ? Number(text) : DEFAULT_DAILY_CHATS;
}

/** Hosting platforms and Next.js set this header. Behind no proxy at all, a client can forge it. */
export const clientIp = (request: Request): string =>
  request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
  request.headers.get('x-real-ip') ||
  'unknown';

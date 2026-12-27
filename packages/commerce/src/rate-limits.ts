import { lt, sql } from 'drizzle-orm';
import type { Db } from './db/client.js';
import { rateLimits } from './db/schema.js';

/** Longer than any window in use. */
const KEEP_MS = 2 * 24 * 60 * 60 * 1000;

export function createRateLimitService(db: Db, now: () => number) {
  return {
    /**
     * Counts one request in a fixed window shared by all server instances. Returns 0 to allow it,
     * or the seconds to wait. The upsert is one statement, so concurrent requests cannot both take
     * the last place.
     */
    async take(key: string, limit: number, windowMs: number): Promise<number> {
      const at = now();
      const windowStart = at - (at % windowMs);
      const [row] = await db
        .insert(rateLimits)
        .values({ key, windowStart, count: 1 })
        .onConflictDoUpdate({
          target: [rateLimits.key, rateLimits.windowStart],
          set: { count: sql`${rateLimits.count} + 1` },
        })
        .returning({ count: rateLimits.count });
      if (row!.count === 1) {
        await db.delete(rateLimits).where(lt(rateLimits.windowStart, at - KEEP_MS));
      }
      return row!.count <= limit ? 0 : Math.max(1, Math.ceil((windowStart + windowMs - at) / 1000));
    },
  };
}

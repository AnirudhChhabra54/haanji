import type { ConfirmationStore, ConfirmationTokenRecord } from '@haanji/guard';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Db } from './db/client.js';
import { confirmationTokens as tokens } from './db/schema.js';

/** Postgres-backed store for the guard. Pass a transaction to spend a token and place atomically. */
export class DbConfirmationStore implements ConfirmationStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  async save(record: ConfirmationTokenRecord): Promise<void> {
    await this.db.insert(tokens).values({
      token: record.tokenHash,
      userId: record.userId,
      phase: record.phase,
      cartHash: record.cartHash,
      acknowledgeOverBudget: record.budgetAcknowledged,
      expiresAt: new Date(record.expiresAt),
      usedAt: record.consumedAt === null ? null : new Date(record.consumedAt),
      createdAt: new Date(record.issuedAt),
    });
  }

  /** Invalidated tokens are reported as unknown, as the guard expects of revoked ones. */
  async find(tokenHash: string): Promise<ConfirmationTokenRecord | null> {
    const [row] = await this.db
      .select()
      .from(tokens)
      .where(and(eq(tokens.token, tokenHash), isNull(tokens.invalidatedAt)));
    if (!row) return null;
    return {
      tokenHash: row.token,
      userId: row.userId,
      cartHash: row.cartHash,
      phase: row.phase,
      budgetAcknowledged: row.acknowledgeOverBudget,
      issuedAt: row.createdAt.getTime(),
      expiresAt: row.expiresAt.getTime(),
      consumedAt: row.usedAt?.getTime() ?? null,
    };
  }

  /** One conditional UPDATE, so exactly one of any number of concurrent callers gets `true`. */
  async consume(tokenHash: string, consumedAt: number): Promise<boolean> {
    const at = new Date(consumedAt);
    const spent = await this.db
      .update(tokens)
      .set({ usedAt: at })
      .where(
        and(
          eq(tokens.token, tokenHash),
          isNull(tokens.usedAt),
          isNull(tokens.invalidatedAt),
          gt(tokens.expiresAt, at),
        ),
      )
      .returning({ token: tokens.token });
    return spent.length === 1;
  }

  /** Call on every cart or address change. */
  async invalidateForUser(userId: string): Promise<void> {
    await this.db
      .update(tokens)
      .set({ invalidatedAt: new Date(this.now()) })
      .where(
        and(eq(tokens.userId, userId), isNull(tokens.usedAt), isNull(tokens.invalidatedAt)),
      );
  }

  revokeForUser(userId: string): Promise<void> {
    return this.invalidateForUser(userId);
  }
}

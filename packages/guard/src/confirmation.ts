import { createHash, randomBytes } from 'node:crypto';
import type { GuardCartSnapshot } from './types.js';

export const DEFAULT_CONFIRMATION_TTL_MS = 10 * 60 * 1000;

/** `preview`: issued by a preview. `reconfirm`: issued for the second high-value confirmation. */
export type ConfirmationPhase = 'preview' | 'reconfirm';

export type ConfirmationFailureCode =
  | 'CONFIRMATION_MISSING'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_ALREADY_USED'
  | 'CONFIRMATION_USER_MISMATCH'
  | 'CONFIRMATION_CART_MISMATCH'
  | 'CONFIRMATION_PHASE_MISMATCH';

export interface ConfirmationTokenRecord {
  /** SHA-256 of the token. The raw token is never stored. */
  tokenHash: string;
  userId: string;
  cartHash: string;
  phase: ConfirmationPhase;
  /** The user accepted exceeding their profile budget when this token was issued. */
  budgetAcknowledged: boolean;
  /** Epoch milliseconds. */
  issuedAt: number;
  expiresAt: number;
  consumedAt: number | null;
}

export interface ConfirmationStore {
  save(record: ConfirmationTokenRecord): Promise<void>;
  find(tokenHash: string): Promise<ConfirmationTokenRecord | null>;
  /**
   * Must be atomic: return true for exactly one caller per token. In SQL:
   * `UPDATE ... SET consumed_at = $2 WHERE token_hash = $1 AND consumed_at IS NULL`.
   */
  consume(tokenHash: string, consumedAt: number): Promise<boolean>;
  /** Delete the user's unused tokens. */
  revokeForUser(userId: string): Promise<void>;
}

/** Process-local reference store. Not suitable for serverless or multi-instance deployments. */
export class InMemoryConfirmationStore implements ConfirmationStore {
  private readonly records = new Map<string, ConfirmationTokenRecord>();

  async save(record: ConfirmationTokenRecord): Promise<void> {
    this.records.set(record.tokenHash, { ...record });
  }

  async find(tokenHash: string): Promise<ConfirmationTokenRecord | null> {
    const record = this.records.get(tokenHash);
    return record ? { ...record } : null;
  }

  async consume(tokenHash: string, consumedAt: number): Promise<boolean> {
    const record = this.records.get(tokenHash);
    if (!record || record.consumedAt !== null) return false;
    record.consumedAt = consumedAt;
    return true;
  }

  async revokeForUser(userId: string): Promise<void> {
    for (const [key, record] of this.records) {
      if (record.userId === userId && record.consumedAt === null) this.records.delete(key);
    }
  }
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** SHA-256 over user, merchant, sorted lines (id, quantity, unit price), total and address. */
export function computeCartStateHash(cart: GuardCartSnapshot): string {
  const lines = cart.lines
    .map((l) => JSON.stringify([l.item.id, l.quantity, l.item.unitPrice]))
    .sort();
  return sha256(
    JSON.stringify([cart.userId, cart.merchantId, lines, cart.total, cart.deliveryAddress]),
  );
}

export interface IssueConfirmationInput {
  store: ConfirmationStore;
  userId: string;
  cartHash: string;
  phase: ConfirmationPhase;
  budgetAcknowledged?: boolean;
  ttlMs?: number;
  now?: number;
}

/** Issue a single-use token. Any earlier unused token of this user stops working. */
export async function issueConfirmationToken(
  input: IssueConfirmationInput,
): Promise<{ token: string; expiresAt: number }> {
  const now = input.now ?? Date.now();
  const expiresAt = now + (input.ttlMs ?? DEFAULT_CONFIRMATION_TTL_MS);
  const token = randomBytes(32).toString('base64url');
  await input.store.revokeForUser(input.userId);
  await input.store.save({
    tokenHash: sha256(token),
    userId: input.userId,
    cartHash: input.cartHash,
    phase: input.phase,
    budgetAcknowledged: input.budgetAcknowledged ?? false,
    issuedAt: now,
    expiresAt,
    consumedAt: null,
  });
  return { token, expiresAt };
}

export interface VerifyConfirmationInput {
  store: ConfirmationStore;
  token: string | null | undefined;
  userId: string;
  cartHash: string;
  /** Omit to accept either phase. */
  expectedPhase?: ConfirmationPhase;
  now?: number;
}

export type VerifyConfirmationResult =
  | { ok: true; record: ConfirmationTokenRecord }
  | { ok: false; code: ConfirmationFailureCode };

/**
 * Check a token. Success does NOT consume it: call `store.consume` before acting.
 * A cart mismatch burns the token, so reverting the cart does not revive it.
 */
export async function verifyConfirmationToken(
  input: VerifyConfirmationInput,
): Promise<VerifyConfirmationResult> {
  const fail = (code: ConfirmationFailureCode): VerifyConfirmationResult => ({ ok: false, code });
  if (!input.token) return fail('CONFIRMATION_MISSING');
  const now = input.now ?? Date.now();
  const record = await input.store.find(sha256(input.token));
  if (!record) return fail('CONFIRMATION_INVALID');
  if (record.userId !== input.userId) return fail('CONFIRMATION_USER_MISMATCH');
  if (record.consumedAt !== null) return fail('CONFIRMATION_ALREADY_USED');
  if (now >= record.expiresAt) return fail('CONFIRMATION_EXPIRED');
  if (input.expectedPhase && record.phase !== input.expectedPhase) {
    return fail('CONFIRMATION_PHASE_MISMATCH');
  }
  if (record.cartHash !== input.cartHash) {
    await input.store.consume(record.tokenHash, now);
    return fail('CONFIRMATION_CART_MISMATCH');
  }
  return { ok: true, record };
}

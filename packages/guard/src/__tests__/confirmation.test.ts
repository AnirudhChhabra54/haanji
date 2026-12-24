import { describe, expect, it } from 'vitest';
import {
  InMemoryConfirmationStore,
  computeCartStateHash,
  issueConfirmationToken,
  verifyConfirmationToken,
} from '../confirmation.js';
import { createGuardEngine } from '../engine.js';
import type { GuardCartSnapshot } from '../types.js';
import { fakeClock, makeCart, user } from './helpers.js';

async function previewed() {
  const clock = fakeClock();
  const guard = createGuardEngine({ now: clock.now });
  const cart = makeCart(500);
  const { confirmationToken } = await guard.evaluatePreview({ user, cart });
  return { guard, clock, cart, confirmationToken };
}

const edited = (cart: GuardCartSnapshot, quantity: number, unitPrice: number) => ({
  ...cart,
  lines: cart.lines.map((l) => ({ item: { ...l.item, unitPrice }, quantity })),
});

describe('confirmation lifecycle', () => {
  it('allows preview then place, with a long random token', async () => {
    const { guard, cart, confirmationToken } = await previewed();
    expect(confirmationToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    const result = await guard.evaluatePlace({ user, cart, confirmationToken });
    expect(result).toMatchObject({ allowed: true, code: 'ORDER_APPROVED' });
  });

  it.each([
    ['quantity edit', (c: GuardCartSnapshot) => edited(c, 2, 500)],
    ['price change', (c: GuardCartSnapshot) => edited(c, 1, 450)],
    ['total change', (c: GuardCartSnapshot) => ({ ...c, total: 501 })],
    ['address change', (c: GuardCartSnapshot) => ({ ...c, deliveryAddress: 'Elsewhere' })],
    ['merchant change', (c: GuardCartSnapshot) => ({ ...c, merchantId: 'm2' })],
  ])('is invalidated by a %s, and reverting does not revive it', async (_, change) => {
    const { guard, cart, confirmationToken } = await previewed();
    const result = await guard.evaluatePlace({ user, cart: change(cart), confirmationToken });
    expect(result).toMatchObject({ allowed: false, code: 'CONFIRMATION_CART_MISMATCH' });
    expect((await guard.evaluatePlace({ user, cart, confirmationToken })).allowed).toBe(false);
  });

  it('rejects another user', async () => {
    const { guard, cart, confirmationToken } = await previewed();
    const other = { userId: 'u2', attributes: {} };
    const result = await guard.evaluatePlace({
      user: other,
      cart: { ...cart, userId: 'u2' },
      confirmationToken,
    });
    expect(result.code).toBe('CONFIRMATION_USER_MISMATCH');
    expect((await guard.evaluatePlace({ user, cart, confirmationToken })).allowed).toBe(true);
  });

  it('expires after ten minutes', async () => {
    const { guard, clock, cart, confirmationToken } = await previewed();
    clock.advance(10 * 60 * 1000);
    const result = await guard.evaluatePlace({ user, cart, confirmationToken });
    expect(result.code).toBe('CONFIRMATION_EXPIRED');
  });

  it('is single use, including under concurrency', async () => {
    const { guard, cart, confirmationToken } = await previewed();
    const results = await Promise.all(
      [1, 2].map(() => guard.evaluatePlace({ user, cart, confirmationToken })),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(1);
    const replay = await guard.evaluatePlace({ user, cart, confirmationToken });
    expect(replay.code).toBe('CONFIRMATION_ALREADY_USED');
  });

  it('reports missing, unknown and superseded tokens', async () => {
    const { guard, cart, confirmationToken } = await previewed();
    expect((await guard.evaluatePlace({ user, cart })).code).toBe('CONFIRMATION_MISSING');
    const unknown = await guard.evaluatePlace({ user, cart, confirmationToken: 'nope' });
    expect(unknown.code).toBe('CONFIRMATION_INVALID');
    await guard.evaluatePreview({ user, cart });
    const old = await guard.evaluatePlace({ user, cart, confirmationToken });
    expect(old.code).toBe('CONFIRMATION_INVALID');
  });

  it('drops tokens on explicit invalidation', async () => {
    const { guard, cart, confirmationToken } = await previewed();
    await guard.invalidateConfirmations('u1');
    const result = await guard.evaluatePlace({ user, cart, confirmationToken });
    expect(result.code).toBe('CONFIRMATION_INVALID');
  });

  it('detects a phase mismatch', async () => {
    const store = new InMemoryConfirmationStore();
    const cartHash = computeCartStateHash(makeCart());
    const { token } = await issueConfirmationToken({
      store,
      userId: 'u1',
      cartHash,
      phase: 'preview',
    });
    const result = await verifyConfirmationToken({
      store,
      token,
      userId: 'u1',
      cartHash,
      expectedPhase: 'reconfirm',
    });
    expect(result).toEqual({ ok: false, code: 'CONFIRMATION_PHASE_MISMATCH' });
  });

  it('hashes independently of line order', () => {
    const line = (id: string) => ({
      item: { id, name: id, unitPrice: 1, metadata: {} },
      quantity: 1,
    });
    expect(computeCartStateHash(makeCart(2, { lines: [line('a'), line('b')] }))).toBe(
      computeCartStateHash(makeCart(2, { lines: [line('b'), line('a')] })),
    );
  });
});

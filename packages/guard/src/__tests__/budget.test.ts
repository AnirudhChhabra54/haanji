import { describe, expect, it } from 'vitest';
import { createGuardEngine } from '../engine.js';
import { makeCart, user } from './helpers.js';

const budgeted = { ...user, defaultBudget: 300 };

describe('maxTotal', () => {
  it('hard blocks at every stage with no token', async () => {
    const guard = createGuardEngine();
    const cart = makeCart(500, { maxTotal: 400 });
    for (const result of [
      await guard.evaluateAdd({ user, cart }),
      await guard.evaluatePreview({ user, cart }),
      await guard.evaluatePlace({ user, cart }),
    ]) {
      expect(result).toMatchObject({ status: 'block', code: 'EXCEEDS_MAX_TOTAL' });
      expect(result.confirmationToken).toBeUndefined();
    }
  });

  it('wins over acknowledgeOverBudget', async () => {
    const result = await createGuardEngine().evaluatePreview({
      user: budgeted,
      cart: makeCart(500, { maxTotal: 400 }),
      acknowledgeOverBudget: true,
    });
    expect(result.code).toBe('EXCEEDS_MAX_TOTAL');
    expect(result.confirmationToken).toBeUndefined();
  });

  it('fails closed on a non-numeric cap', async () => {
    const cart = makeCart(500, { maxTotal: Number.NaN });
    expect((await createGuardEngine().evaluatePreview({ user, cart })).code).toBe('INVALID_CART');
  });
});

describe('profile budget', () => {
  it('needs acknowledgement, which carries through to place', async () => {
    const guard = createGuardEngine();
    const cart = makeCart(500);
    const first = await guard.evaluatePreview({ user: budgeted, cart });
    expect(first).toMatchObject({ status: 'require_confirmation', code: 'OVER_PROFILE_BUDGET' });
    expect(first.confirmationToken).toBeUndefined();

    const { confirmationToken } = await guard.evaluatePreview({
      user: budgeted,
      cart,
      acknowledgeOverBudget: true,
    });
    const placed = await guard.evaluatePlace({ user: budgeted, cart, confirmationToken });
    expect(placed.allowed).toBe(true);
  });

  it('blocks place if the budget drops after preview', async () => {
    const guard = createGuardEngine();
    const cart = makeCart(500);
    const { confirmationToken } = await guard.evaluatePreview({ user, cart });
    const result = await guard.evaluatePlace({ user: budgeted, cart, confirmationToken });
    expect(result.code).toBe('OVER_PROFILE_BUDGET');
  });

  it('only warns at add', async () => {
    const result = await createGuardEngine().evaluateAdd({ user: budgeted, cart: makeCart(500) });
    expect(result.allowed).toBe(true);
    expect(result.warnings[0]?.code).toBe('OVER_PROFILE_BUDGET');
  });
});

describe('high-value orders', () => {
  it('needs two confirmations with distinct tokens above 2000', async () => {
    const guard = createGuardEngine();
    const cart = makeCart(2001);
    const preview = await guard.evaluatePreview({ user, cart });
    const first = await guard.evaluatePlace({
      user,
      cart,
      confirmationToken: preview.confirmationToken,
    });
    expect(first).toMatchObject({
      status: 'require_reconfirmation',
      allowed: false,
      code: 'HIGH_VALUE_RECONFIRM_REQUIRED',
    });
    expect(first.confirmationToken).toBeDefined();
    expect(first.confirmationToken).not.toBe(preview.confirmationToken);

    const replay = await guard.evaluatePlace({
      user,
      cart,
      confirmationToken: preview.confirmationToken,
    });
    expect(replay.code).toBe('CONFIRMATION_ALREADY_USED');

    const second = await guard.evaluatePlace({
      user,
      cart,
      confirmationToken: first.confirmationToken,
    });
    expect(second.allowed).toBe(true);
  });

  it('needs one confirmation at exactly 2000', async () => {
    const guard = createGuardEngine();
    const cart = makeCart(2000);
    const { confirmationToken } = await guard.evaluatePreview({ user, cart });
    expect((await guard.evaluatePlace({ user, cart, confirmationToken })).allowed).toBe(true);
  });

  it('honours a configured threshold', async () => {
    const guard = createGuardEngine({ highValueThreshold: 100 });
    const cart = makeCart(101);
    const { confirmationToken } = await guard.evaluatePreview({ user, cart });
    const result = await guard.evaluatePlace({ user, cart, confirmationToken });
    expect(result.status).toBe('require_reconfirmation');
  });
});

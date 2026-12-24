import { InMemoryConfirmationStore } from '@haanji/guard';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DbConfirmationStore,
  computeOrderStatus,
  confirmationTokens,
  type OrderView,
  type User,
} from '../index.js';
import { START, createHarness, refusal, setOpen, setPrice, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.service.close());

/** D0001 costs 343. */
async function preview(user: User, quantity = 1): Promise<string> {
  await h.service.addToCart(user, { dishId: 'D0001', quantity });
  return (await h.service.previewOrder(user)).confirmationId;
}

async function order(user: User, dishId = 'D0001', quantity = 1): Promise<OrderView> {
  h.clock.advance(1);
  await h.service.addToCart(user, { dishId, quantity });
  const { confirmationId } = await h.service.previewOrder(user);
  const result = await h.service.placeOrder(user, { confirmationId });
  if (result.status !== 'placed') throw new Error('not placed');
  return result.order;
}

describe('confirmation', () => {
  it('places once, clears the cart and records the order', async () => {
    const user = await h.newUser();
    const confirmationId = await preview(user, 2);
    const result = await h.service.placeOrder(user, { confirmationId });
    expect(result).toMatchObject({
      status: 'placed',
      order: { total: 686, status: 'PLACED', deliveryAddress: '12 MG Road' },
    });
    expect((await h.service.viewCart(user)).items).toEqual([]);
    await refusal(h.service.placeOrder(user, { confirmationId }), 'CONFIRMATION_ALREADY_USED');
    expect(await h.service.listOrders(user)).toHaveLength(1);
  });

  it('places one order when the same confirmation is sent many times at once', async () => {
    const user = await h.newUser();
    const confirmationId = await preview(user);
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => h.service.placeOrder(user, { confirmationId })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await h.service.listOrders(user)).toHaveLength(1);
  });

  it.each<[string, (user: User) => Promise<unknown>]>([
    ['add', (u) => h.service.addToCart(u, { dishId: 'D0002' })],
    ['update', (u) => h.service.updateCartItem(u, { dishId: 'D0001', quantity: 2 })],
    ['clear', (u) => h.service.clearCart(u)],
    ['address change', (u) => h.service.auth.updateUserProfile(u.id, { address: '9 New Road' })],
    ['newer preview', (u) => h.service.previewOrder(u)],
  ])('is invalidated by: %s', async (_, change) => {
    const user = await h.newUser();
    const confirmationId = await preview(user);
    await change(user);
    await refusal(h.service.placeOrder(user, { confirmationId }), 'CONFIRMATION_INVALID');
    expect(await h.service.listOrders(user)).toEqual([]);
  });

  it('is not revived by undoing the edit', async () => {
    const user = await h.newUser();
    const confirmationId = await preview(user);
    await h.service.updateCartItem(user, { dishId: 'D0001', quantity: 2 });
    await h.service.updateCartItem(user, { dishId: 'D0001', quantity: 1 });
    await refusal(h.service.placeOrder(user, { confirmationId }), 'CONFIRMATION_INVALID');
  });

  it('is burned for good by a price change', async () => {
    const user = await h.newUser();
    const confirmationId = await preview(user);
    await setPrice(h, 'D0001', 300);
    await refusal(h.service.placeOrder(user, { confirmationId }), 'CONFIRMATION_CART_MISMATCH');
    await setPrice(h, 'D0001', 343);
    await refusal(h.service.placeOrder(user, { confirmationId }), 'CONFIRMATION_ALREADY_USED');
  });

  it('expires after 10 minutes', async () => {
    const user = await h.newUser();
    const confirmationId = await preview(user);
    h.clock.advance(600);
    await refusal(h.service.placeOrder(user, { confirmationId }), 'CONFIRMATION_EXPIRED');
  });

  it('refuses missing and made-up ids', async () => {
    const user = await h.newUser();
    await preview(user);
    await refusal(h.service.placeOrder(user, { confirmationId: '' }), 'CONFIRMATION_MISSING');
    await refusal(h.service.placeOrder(user, { confirmationId: 'nope' }), 'CONFIRMATION_INVALID');
  });

  it('re-checks the profile when placing', async () => {
    const user = await h.newUser();
    await h.service.addToCart(user, { dishId: 'D0002' });
    await h.service.auth.updateUserProfile(user.id, { diet: 'veg' });
    await refusal(h.service.previewOrder(user), 'DIET_CONFLICT');
  });

  it('needs an address and a non-empty cart', async () => {
    const user = await h.newUser({ address: undefined });
    await refusal(h.service.previewOrder(user), 'EMPTY_CART');
    await h.service.addToCart(user, { dishId: 'D0001' });
    const error = await refusal(h.service.previewOrder(user), 'MISSING_ADDRESS');
    expect(error.remediation).toContain('address');
  });

  it('stores only a hash of the confirmation id', async () => {
    const confirmationId = await preview(await h.newUser());
    const rows = await h.service.db.select().from(confirmationTokens);
    expect(JSON.stringify(rows)).not.toContain(confirmationId);
  });
});

it('spends a stored token once, and never when expired or invalidated', async () => {
  const { id: userId } = await h.newUser();
  const record = (tokenHash: string) => ({
    tokenHash,
    userId,
    cartHash: 'c',
    phase: 'preview' as const,
    budgetAcknowledged: true,
    issuedAt: START,
    expiresAt: START + 1000,
    consumedAt: null,
  });
  const db = new DbConfirmationStore(h.service.db, () => START);
  // Both stores must behave the same for the guard.
  for (const store of [db, new InMemoryConfirmationStore()]) {
    await store.save(record('t1'));
    expect(await store.find('t1')).toEqual(record('t1'));
    const spent = await Promise.all(Array.from({ length: 6 }, () => store.consume('t1', START + 1)));
    expect(spent.filter(Boolean)).toHaveLength(1);
    await store.save(record('t2'));
    await store.revokeForUser(userId);
    expect(await store.find('t2')).toBeNull();
    expect(await store.consume('t2', START + 1)).toBe(false);
    expect((await store.find('t1'))?.consumedAt).toBe(START + 1);
  }
  await db.save(record('t3'));
  expect(await db.consume('t3', START + 1000)).toBe(false);
});

describe('budgets', () => {
  it('needs an explicit acknowledgement above the profile budget', async () => {
    const user = await h.newUser({ defaultBudget: 300 });
    const cart = await h.service.addToCart(user, { dishId: 'D0001' });
    expect(cart.warnings.map((w) => w.code)).toContain('OVER_PROFILE_BUDGET');
    await refusal(h.service.previewOrder(user), 'OVER_PROFILE_BUDGET');
    const { confirmationId } = await h.service.previewOrder(user, { acknowledgeOverBudget: true });
    expect((await h.service.placeOrder(user, { confirmationId })).status).toBe('placed');
  });

  it('asks twice above 2000 and places nothing the first time', async () => {
    const user = await h.newUser();
    await h.service.addToCart(user, { dishId: 'D0001', quantity: 6 });
    const first = await h.service.previewOrder(user);
    expect(first).toMatchObject({ requiresHighValueReconfirm: true, cart: { total: 2058 } });
    const second = await h.service.placeOrder(user, first);
    if (second.status !== 'second_confirmation_required') throw new Error('expected reconfirmation');
    expect(second.confirmationId).not.toBe(first.confirmationId);
    expect(second.total).toBe(2058);
    expect(await h.service.listOrders(user)).toEqual([]);
    await refusal(h.service.placeOrder(user, first), 'CONFIRMATION_ALREADY_USED');
    expect((await h.service.placeOrder(user, second)).status).toBe('placed');
    await refusal(h.service.placeOrder(user, second), 'CONFIRMATION_ALREADY_USED');
    expect(await h.service.listOrders(user)).toHaveLength(1);
  });

  it('asks once at exactly 2000', async () => {
    const user = await h.newUser();
    await setPrice(h, 'D0004', 2000);
    await h.service.addToCart(user, { dishId: 'D0004' });
    const result = await h.service.previewOrder(user);
    expect(result.requiresHighValueReconfirm).toBe(false);
    expect((await h.service.placeOrder(user, result)).status).toBe('placed');
  });

  it('keeps the second confirmation separate from budget acknowledgement', async () => {
    const user = await h.newUser({ defaultBudget: 400 });
    await h.service.addToCart(user, { dishId: 'D0001', quantity: 6 });
    const first = await h.service.previewOrder(user, { acknowledgeOverBudget: true });
    const second = await h.service.placeOrder(user, first);
    if (second.status !== 'second_confirmation_required') throw new Error('expected reconfirmation');
    expect((await h.service.placeOrder(user, second)).status).toBe('placed');
  });
});

describe('lifecycle', () => {
  it.each([
    [0, 'PLACED'],
    [19, 'PLACED'],
    [20, 'ACCEPTED'],
    [44, 'ACCEPTED'],
    [45, 'PREPARING'],
    [89, 'PREPARING'],
    [90, 'OUT_FOR_DELIVERY'],
    [149, 'OUT_FOR_DELIVERY'],
    [150, 'DELIVERED'],
    [9999, 'DELIVERED'],
  ])('after %i seconds is %s', (seconds, status) => {
    const placedAt = new Date(START);
    const view = computeOrderStatus({ placedAt, cancelledAt: null }, START + seconds * 1000);
    expect(view.status).toBe(status);
    expect(view.cancellable).toBe(seconds < 90);
    expect(view.timeline).toHaveLength(5);
    expect(view.timeline.filter((e) => e.reached).at(-1)!.status).toBe(status);
    expect(view.nextChangeAt === null).toBe(status === 'DELIVERED');
  });

  it('stays cancelled, keeping the stages it had reached', () => {
    const order = { placedAt: new Date(START), cancelledAt: new Date(START + 30_000) };
    const view = computeOrderStatus(order, START + 999_000);
    expect(view.status).toBe('CANCELLED');
    expect(view.timeline.map((e) => e.status)).toEqual(['PLACED', 'ACCEPTED', 'CANCELLED']);
  });

  it.each([0, 20, 45, 89])('can be cancelled after %i seconds, once', async (seconds) => {
    const user = await h.newUser();
    const { orderId } = await order(user);
    h.clock.advance(seconds);
    expect((await h.service.cancelOrder(user, orderId)).status).toBe('CANCELLED');
    await refusal(h.service.cancelOrder(user, orderId), 'ORDER_ALREADY_CANCELLED');
    h.clock.advance(500);
    expect((await h.service.trackOrder(user, orderId)).status).toBe('CANCELLED');
  });

  it.each([90, 150])('cannot be cancelled after %i seconds', async (seconds) => {
    const user = await h.newUser();
    const { orderId } = await order(user);
    h.clock.advance(seconds);
    await refusal(h.service.cancelOrder(user, orderId), 'ORDER_NOT_CANCELLABLE');
  });
});

it('isolates users from each other', async () => {
  const [a, b] = [await h.newUser(), await h.newUser()];
  const { orderId } = await order(a);
  await refusal(h.service.trackOrder(b, orderId), 'ORDER_NOT_FOUND');
  await refusal(h.service.cancelOrder(b, orderId), 'ORDER_NOT_FOUND');
  expect(await h.service.listOrders(b)).toEqual([]);
  expect((await h.service.trackOrder(a, orderId)).status).toBe('PLACED');

  const confirmationId = await preview(a);
  await refusal(h.service.placeOrder(b, { confirmationId }), 'CONFIRMATION_USER_MISMATCH');
  await preview(b);
  await refusal(h.service.placeOrder(b, { confirmationId }), 'CONFIRMATION_USER_MISMATCH');
  // B's attempts must not have spent A's confirmation.
  expect((await h.service.placeOrder(a, { confirmationId })).status).toBe('placed');
});

describe('your usual', () => {
  it('ranks by frequency and ignores cancelled orders', async () => {
    const user = await h.newUser();
    expect(await h.service.getUsualOrders(user)).toEqual([]);
    const [other] = await h.menu('R007');
    await order(user, other!.id);
    const cancelled = await order(user, 'D0002');
    await h.service.cancelOrder(user, cancelled.orderId);
    await order(user, 'D0001', 2);
    await order(user, 'D0001', 3);
    const usual = await h.service.getUsualOrders(user);
    expect(usual.map((u) => [u.restaurant.id, u.orderCount])).toEqual([
      ['R001', 2],
      ['R007', 1],
    ]);
    expect(usual[0]).toMatchObject({ reorderable: true, currentTotal: 3 * 343 });
    expect(usual[0]!.dishes).toHaveLength(1);
    expect(usual[0]!.dishes[0]).toMatchObject({ timesOrdered: 2, lastQuantity: 3, available: true });
    expect(usual[1]!.restaurant.descriptionSanitized).toBe(true);
  });

  it('flags price, diet, allergy and closure changes', async () => {
    const user = await h.newUser();
    await order(user, 'D0003');
    const first = async () => (await h.service.getUsualOrders(user))[0]!;

    await setPrice(h, 'D0003', 400);
    expect((await first()).dishes[0]).toMatchObject({
      priceChanged: true,
      lastUnitPrice: 343,
      dish: { price: 400 },
      available: true,
    });
    await setPrice(h, 'D0003', 343);

    await h.service.auth.updateUserProfile(user.id, { allergens: ['wheat'] });
    expect((await first()).dishes[0]).toMatchObject({ available: false, dish: { allergenBlocked: true } });
    await h.service.auth.updateUserProfile(user.id, { allergens: [] });

    await order(user, 'D0002');
    await h.service.auth.updateUserProfile(user.id, { diet: 'veg' });
    const usual = await first();
    expect(usual.reorderable).toBe(false);
    expect(usual.dishes.find((d) => d.dish.dishId === 'D0002')).toMatchObject({
      available: false,
      dish: { dietCompatible: false },
    });

    await setOpen(h, 'R001', false);
    expect((await first()).dishes.every((d) => !d.available)).toBe(true);
    await setOpen(h, 'R001', true);
  });
});

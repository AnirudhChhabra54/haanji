import { dishes, restaurants } from '@haanji/commerce';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness, type Json, type TestUser } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

/** D0001 costs 343 at R001. */
async function preview(user: TestUser, quantity = 1): Promise<Json> {
  await user.ok('add_to_cart', { dish_id: 'D0001', quantity });
  return user.ok('preview_order');
}

const orderCount = async ({ user }: TestUser) => (await h.commerce.listOrders(user)).length;

describe('confirmation', () => {
  it('previews, places, tracks and cancels', async () => {
    const u = await h.newUser();
    const p = await preview(u, 2);
    expect(p).toMatchObject({
      status: 'ready',
      requires_high_value_reconfirm: false,
      total: 686,
      delivery_address: '1 Test Street, Bengaluru',
      items: [{ dish_id: 'D0001', quantity: 2 }],
      next_step: expect.stringContaining('place_order'),
    });
    expect(Date.parse(p.expires_at)).toBeGreaterThan(0);
    expect(await orderCount(u)).toBe(0);

    const placed = await u.ok('place_order', { confirmation_id: p.confirmation_id });
    expect(placed).toMatchObject({
      status: 'placed',
      order: { total: 686, delivery_address: '1 Test Street, Bengaluru' },
    });
    const { order_id } = placed;
    expect((await u.ok('view_cart')).items).toEqual([]);

    h.clock.advance(50);
    const tracked = await u.ok('track_order', { order_id });
    expect(tracked).toMatchObject({ order_id, status: 'PREPARING', cancellable: true });
    expect(tracked.timeline.map((t: Json) => [t.status, t.reached])).toEqual([
      ['PLACED', true],
      ['ACCEPTED', true],
      ['PREPARING', true],
      ['OUT_FOR_DELIVERY', false],
      ['DELIVERED', false],
    ]);
    expect(await u.ok('cancel_order', { order_id })).toMatchObject({ status: 'CANCELLED' });
    await u.refused('ORDER_ALREADY_CANCELLED', 'cancel_order', { order_id });
    expect(await u.ok('track_order', { order_id })).toMatchObject({ status: 'CANCELLED' });
  });

  it('is too late to cancel once the order is on its way', async () => {
    const u = await h.newUser();
    const { confirmation_id } = await preview(u);
    const { order_id } = await u.ok('place_order', { confirmation_id });
    h.clock.advance(100);
    await u.refused('ORDER_NOT_CANCELLABLE', 'cancel_order', { order_id });
    h.clock.advance(100);
    expect(await u.ok('track_order', { order_id })).toMatchObject({ status: 'DELIVERED', final: true });
  });

  it('is required, and cannot be made up', async () => {
    const u = await h.newUser();
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    await u.refused('VALIDATION_ERROR', 'place_order');
    await u.refused('VALIDATION_ERROR', 'place_order', { confirmation_id: ' ' });
    const error = await u.refused('CONFIRMATION_INVALID', 'place_order', {
      confirmation_id: 'user-said-yes',
    });
    expect(error.remediation).toContain('preview_order');
    expect(await orderCount(u)).toBe(0);
  });

  it.each<[string, Record<string, unknown>]>([
    ['add_to_cart', { dish_id: 'D0005' }],
    ['update_cart_item', { dish_id: 'D0001', quantity: 2 }],
    ['preview_order', {}],
  ])('is cancelled by %s', async (tool, args) => {
    const u = await h.newUser();
    const { confirmation_id } = await preview(u);
    await u.ok(tool, args);
    await u.refused('CONFIRMATION_INVALID', 'place_order', { confirmation_id });
    expect(await orderCount(u)).toBe(0);
  });

  it('is cancelled by clear_cart, even if the same cart is rebuilt', async () => {
    const u = await h.newUser();
    const { confirmation_id } = await preview(u);
    await u.ok('clear_cart');
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    await u.refused('CONFIRMATION_INVALID', 'place_order', { confirmation_id });
  });

  it('works once, even when sent many times at once', async () => {
    const u = await h.newUser();
    const { confirmation_id } = await preview(u);
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        u.client.callTool({ name: 'place_order', arguments: { confirmation_id } }),
      ),
    );
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    await u.refused('CONFIRMATION_ALREADY_USED', 'place_order', { confirmation_id });
    expect(await orderCount(u)).toBe(1);
  });

  it('expires after 10 minutes', async () => {
    const u = await h.newUser();
    const { confirmation_id } = await preview(u);
    h.clock.advance(601);
    await u.refused('CONFIRMATION_EXPIRED', 'place_order', { confirmation_id });
  });

  it('needs something in the cart', async () => {
    const u = await h.newUser();
    await u.refused('EMPTY_CART', 'preview_order');
  });
});

it('gives place_order no way to change the delivery address', async () => {
  const u = await h.newUser();
  const { confirmation_id } = await preview(u);
  for (const field of ['delivery_address', 'deliveryAddress', 'address']) {
    const error = await u.refused('VALIDATION_ERROR', 'place_order', {
      confirmation_id,
      [field]: '221B Baker Street',
    });
    expect(error.message).toContain(field);
  }
  expect(await orderCount(u)).toBe(0);
  // The refusals did not spend the confirmation.
  const { order } = await u.ok('place_order', { confirmation_id });
  expect(order.delivery_address).toBe('1 Test Street, Bengaluru');
});

describe('budgets', () => {
  it('never passes max_total, even with an acknowledgement', async () => {
    const u = await h.newUser();
    await u.ok('add_to_cart', { dish_id: 'D0001', quantity: 2 });
    const error = await u.refused('EXCEEDS_MAX_TOTAL', 'preview_order', {
      max_total: 500,
      acknowledge_over_budget: true,
    });
    expect(JSON.stringify(error)).not.toContain('confirmation_id":');
    // The cap is remembered when it is left out of the next call.
    await u.refused('EXCEEDS_MAX_TOTAL', 'preview_order');
    await u.ok('update_cart_item', { dish_id: 'D0001', quantity: 1 });
    await u.ok('preview_order');
  });

  it('passes the profile budget only when acknowledged', async () => {
    const u = await h.newUser({ budget: 300 });
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    const error = await u.refused('OVER_PROFILE_BUDGET', 'preview_order');
    expect(error.remediation).toContain('acknowledge_over_budget: true');
    const p = await u.ok('preview_order', { acknowledge_over_budget: true });
    expect(p.warnings.map((w: Json) => w.code)).toContain('OVER_PROFILE_BUDGET');
    const { confirmation_id } = p;
    expect(await u.ok('place_order', { confirmation_id })).toMatchObject({ status: 'placed' });
  });

  it('asks twice above 2000 rupees, and orders nothing the first time', async () => {
    const u = await h.newUser();
    const first = await preview(u, 6);
    expect(first).toMatchObject({ total: 2058, requires_high_value_reconfirm: true });
    expect(first.warnings.map((w: Json) => w.code)).toContain('HIGH_VALUE_ORDER');
    const second = await u.ok('place_order', { confirmation_id: first.confirmation_id });
    expect(second).toMatchObject({
      status: 'second_confirmation_required',
      total: 2058,
      cart: { items: [{ dish_id: 'D0001', quantity: 6 }] },
    });
    expect(second).not.toHaveProperty('order_id');
    expect(second.confirmation_id).not.toBe(first.confirmation_id);
    expect(await orderCount(u)).toBe(0);
    await u.refused('CONFIRMATION_ALREADY_USED', 'place_order', {
      confirmation_id: first.confirmation_id,
    });
    expect(
      await u.ok('place_order', { confirmation_id: second.confirmation_id }),
    ).toMatchObject({ status: 'placed' });
    expect(await orderCount(u)).toBe(1);
  });
});

describe('isolation between users', () => {
  it("hides another user's orders", async () => {
    const [a, b] = [await h.newUser(), await h.newUser()];
    const { confirmation_id } = await preview(a);
    const { order_id } = await a.ok('place_order', { confirmation_id });
    await b.refused('ORDER_NOT_FOUND', 'track_order', { order_id });
    await b.refused('ORDER_NOT_FOUND', 'cancel_order', { order_id });
    expect(await a.ok('track_order', { order_id })).toMatchObject({ status: 'PLACED' });
  });

  it("refuses another user's confirmation without spending it", async () => {
    const [a, b] = [await h.newUser(), await h.newUser()];
    const { confirmation_id } = await preview(a);
    await b.ok('add_to_cart', { dish_id: 'D0001' });
    await b.refused('CONFIRMATION_USER_MISMATCH', 'place_order', { confirmation_id });
    expect(await orderCount(b)).toBe(0);
    expect(await a.ok('place_order', { confirmation_id })).toMatchObject({ status: 'placed' });
  });
});

// These change the shared catalogue, so they run last.
describe('changes between preview and place', () => {
  it('refuses when the restaurant has closed', async () => {
    const u = await h.newUser();
    const { confirmation_id } = await preview(u);
    await h.commerce.db.update(restaurants).set({ isOpen: false });
    await u.refused('RESTAURANT_CLOSED', 'place_order', { confirmation_id });
    await u.refused('RESTAURANT_CLOSED', 'preview_order');
    expect((await u.ok('view_cart')).blockers).toMatchObject([{ code: 'RESTAURANT_CLOSED' }]);
    await h.commerce.db.update(restaurants).set({ isOpen: true });
  });

  it('refuses when a price has changed', async () => {
    const u = await h.newUser();
    const { confirmation_id } = await preview(u);
    await h.commerce.db.update(dishes).set({ price: 100 });
    await u.refused('CONFIRMATION_CART_MISMATCH', 'place_order', { confirmation_id });
    expect(await orderCount(u)).toBe(0);
  });
});

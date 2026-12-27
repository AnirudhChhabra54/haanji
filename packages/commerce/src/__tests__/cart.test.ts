import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDataset, type Diet, type DishRow } from '../index.js';
import { createHarness, refusal, setOpen, setPrice, type Harness } from './helpers.js';

const CLOSED = ['R013', 'R026', 'R039', 'R052', 'R065', 'R078', 'R091', 'R104', 'R117'];

let h: Harness;
let data: Awaited<ReturnType<typeof loadDataset>>;
beforeAll(async () => {
  h = await createHarness();
  data = await loadDataset();
});
afterAll(() => h.service.close());

const inOpenRestaurant = (test: (d: DishRow) => boolean): DishRow =>
  data.dishes.find((d) => !CLOSED.includes(d.restaurantId) && test(d))!;

describe('diet and allergens on add', () => {
  const samples: Record<string, (d: DishRow) => boolean> = {
    jain: (d) => d.vegType === 'veg' && d.jainFriendly,
    veg: (d) => d.vegType === 'veg' && !d.jainFriendly,
    egg: (d) => d.vegType === 'egg',
    nonveg: (d) => d.vegType === 'nonveg',
  };
  it.each<[Diet, string[]]>([
    ['jain', ['jain']],
    ['veg', ['jain', 'veg']],
    ['eggetarian', ['jain', 'veg', 'egg']],
    ['nonveg', ['jain', 'veg', 'egg', 'nonveg']],
  ])('lets %s add only %j dishes', async (diet, ok) => {
    for (const [kind, test] of Object.entries(samples)) {
      const user = await h.newUser({ diet });
      const add = h.service.addToCart(user, { dishId: inOpenRestaurant(test).id });
      if (ok.includes(kind)) expect((await add).items).toHaveLength(1);
      else await refusal(add, 'DIET_CONFLICT');
    }
  });

  it('blocks D0001 for jain', async () => {
    const user = await h.newUser({ diet: 'jain' });
    await refusal(h.service.addToCart(user, { dishId: 'D0001' }), 'DIET_CONFLICT');
    expect((await h.service.viewCart(user)).items).toEqual([]);
  });

  it.each([
    ['milk', 'dairy'],
    ['wheat', 'gluten'],
    ['shrimp', 'shellfish'],
    ['nuts', 'peanut'],
    ['nuts', 'tree_nut'],
  ])('blocks a %s allergy on a dish tagged %s', async (allergen, tag) => {
    const user = await h.newUser({ allergens: [allergen] });
    const dish = inOpenRestaurant((d) => d.allergens.includes(tag));
    await refusal(h.service.addToCart(user, { dishId: dish.id }), 'ALLERGEN_CONFLICT');
  });

  it('blocks Fish Fry for fish, and warns about sesame through to the preview', async () => {
    const fish = await h.newUser({ allergens: ['fish'] });
    const fry = inOpenRestaurant((d) => d.name.startsWith('Fish Fry'));
    await refusal(h.service.addToCart(fish, { dishId: fry.id }), 'ALLERGEN_CONFLICT');

    const sesame = await h.newUser({ allergens: ['sesame'] });
    const codes = (r: { warnings: { code: string }[] }) => r.warnings.map((w) => w.code);
    expect(codes(await h.service.addToCart(sesame, { dishId: 'D0001' }))).toContain('allergen_unverified');
    expect(codes(await h.service.previewOrder(sesame))).toContain('allergen_unverified');
  });
});

describe('open and closed restaurants', () => {
  it('blocks all 9 closed restaurants', async () => {
    expect(data.restaurants.filter((r) => !r.isOpen).map((r) => r.id)).toEqual(CLOSED);
    const user = await h.newUser();
    for (const id of CLOSED) {
      const [dish] = await h.menu(id);
      await refusal(h.service.addToCart(user, { dishId: dish!.id }), 'RESTAURANT_CLOSED');
    }
  });

  it('ignores open_hours: 18:00-02:00 restaurants take orders at 12:30 IST', async () => {
    const evening = data.restaurants.filter((r) => r.openHours === '18:00-02:00' && r.isOpen);
    expect(evening.length).toBeGreaterThan(0);
    for (const r of evening) {
      const user = await h.newUser();
      const [dish] = await h.menu(r.id);
      expect((await h.service.addToCart(user, { dishId: dish!.id })).items).toHaveLength(1);
    }
  });

  it('blocks preview and place if the restaurant closes later', async () => {
    const user = await h.newUser();
    await h.service.addToCart(user, { dishId: 'D0001' });
    const { confirmationId } = await h.service.previewOrder(user);
    await setOpen(h, 'R001', false);
    try {
      await refusal(h.service.placeOrder(user, { confirmationId }), 'RESTAURANT_CLOSED');
      await refusal(h.service.previewOrder(user), 'RESTAURANT_CLOSED');
      expect((await h.service.viewCart(user)).blockers[0]!.code).toBe('RESTAURANT_CLOSED');
      expect(await h.service.listOrders(user)).toEqual([]);
    } finally {
      await setOpen(h, 'R001', true);
    }
  });
});

describe('cart', () => {
  it('keys lines by dish id when names repeat at different prices', async () => {
    const byName = Map.groupBy(
      data.dishes.filter((d) => !CLOSED.includes(d.restaurantId)),
      (d) => `${d.restaurantId}|${d.name}`,
    );
    const twins = [...byName.values()].find((g) => g.length > 1 && g[0]!.price !== g[1]!.price)!;
    const [a, b] = twins as [DishRow, DishRow];
    const user = await h.newUser();
    await h.service.addToCart(user, { dishId: a.id });
    const cart = await h.service.addToCart(user, { dishId: b.id, quantity: 2 });
    expect(cart.items.map((i) => [i.dishId, i.unitPrice, i.quantity])).toEqual([
      [a.id, a.price, 1],
      [b.id, b.price, 2],
    ]);
    expect(cart.total).toBe(a.price + 2 * b.price);
  });

  it('totals without fees and uses the slowest dish for the ETA', async () => {
    const user = await h.newUser();
    const [a, b] = [await h.dish('D0001'), await h.dish('D0002')];
    await h.service.addToCart(user, { dishId: 'D0001', quantity: 2 });
    const cart = await h.service.addToCart(user, { dishId: 'D0002' });
    expect(cart.total).toBe(2 * a.price + b.price);
    expect(cart.subtotal).toBe(cart.total);
    const { dishes } = await h.service.getMenu(user, 'R001');
    const eta = (id: string) => dishes.find((d) => d.dishId === id)!.etaMinutes;
    expect(cart.etaMinutes).toBe(Math.max(eta('D0001'), eta('D0002')));
  });

  it('refuses a second restaurant and keeps the cart', async () => {
    const user = await h.newUser();
    const before = await h.service.addToCart(user, { dishId: 'D0001', maxTotal: 900 });
    const [other] = await h.menu('R002');
    const error = await refusal(
      h.service.addToCart(user, { dishId: other!.id }),
      'CART_RESTAURANT_CONFLICT',
    );
    expect(error.remediation).toContain('clear_cart');
    expect(await h.service.viewCart(user)).toEqual(before);
    await h.service.clearCart(user);
    const after = await h.service.addToCart(user, { dishId: other!.id });
    expect(after.maxTotal).toBeNull();
    expect(after.warnings.map((w) => w.code)).toContain('DIFFERENT_CITY');
  });

  it('does not suggest clearing the cart for a dish that would be refused anyway', async () => {
    const user = await h.newUser();
    await h.service.addToCart(user, { dishId: 'D0001' });
    const [closed] = await h.menu('R013');
    await refusal(h.service.addToCart(user, { dishId: closed!.id }), 'RESTAURANT_CLOSED');
  });

  it('updates, removes and resets', async () => {
    const user = await h.newUser();
    await h.service.addToCart(user, { dishId: 'D0001', maxTotal: 1500 });
    await h.service.addToCart(user, { dishId: 'D0002' });
    const updated = await h.service.updateCartItem(user, { dishId: 'D0001', quantity: 3 });
    expect(updated.items.map((i) => i.quantity)).toEqual([3, 1]);
    await h.service.updateCartItem(user, { dishId: 'D0002', quantity: 0 });
    const empty = await h.service.updateCartItem(user, { dishId: 'D0001', quantity: 0 });
    expect(empty).toMatchObject({ items: [], restaurant: null, maxTotal: null, total: 0 });
    await refusal(
      h.service.updateCartItem(user, { dishId: 'D0001', quantity: 1 }),
      'ITEM_NOT_IN_CART',
    );
  });

  it.each([0, -1, 1.5, Number.NaN, 101])('rejects adding a quantity of %d', async (quantity) => {
    const user = await h.newUser();
    await refusal(h.service.addToCart(user, { dishId: 'D0001', quantity }), 'VALIDATION_ERROR');
  });

  it('rejects an unknown dish', async () => {
    await refusal(h.service.addToCart(await h.newUser(), { dishId: 'D9999' }), 'DISH_NOT_FOUND');
  });

  it('loses no update when adds run at once', async () => {
    const user = await h.newUser();
    await Promise.all(Array.from({ length: 5 }, () => h.service.addToCart(user, { dishId: 'D0001' })));
    expect((await h.service.viewCart(user)).items[0]!.quantity).toBe(5);
  });
});

describe('maxTotal', () => {
  it('blocks add and update over the cap, and suggests dishes that fit', async () => {
    const user = await h.newUser();
    const error = await refusal(
      h.service.addToCart(user, { dishId: 'D0001', maxTotal: 300 }),
      'EXCEEDS_MAX_TOTAL',
    );
    const alternatives = error.details.alternatives as { price: number; compatible: boolean }[];
    expect(alternatives.length).toBeGreaterThan(0);
    expect(alternatives.every((d) => d.price <= 300 && d.compatible)).toBe(true);
    expect((await h.service.viewCart(user)).items).toEqual([]);

    await h.service.addToCart(user, { dishId: 'D0001', maxTotal: 500 });
    await refusal(
      h.service.updateCartItem(user, { dishId: 'D0001', quantity: 2 }),
      'EXCEEDS_MAX_TOTAL',
    );
    await refusal(h.service.addToCart(user, { dishId: 'D0001' }), 'EXCEEDS_MAX_TOTAL');
  });

  it('keeps a cap stated at preview, and lets the user step down to it', async () => {
    const user = await h.newUser();
    const { price } = await h.dish('D0001');
    await h.service.addToCart(user, { dishId: 'D0001', quantity: 4 });
    await refusal(h.service.previewOrder(user, { maxTotal: 2 * price }), 'EXCEEDS_MAX_TOTAL');
    await refusal(h.service.previewOrder(user, { acknowledgeOverBudget: true }), 'EXCEEDS_MAX_TOTAL');
    await h.service.updateCartItem(user, { dishId: 'D0001', quantity: 3 });
    await refusal(h.service.previewOrder(user), 'EXCEEDS_MAX_TOTAL');
    await h.service.updateCartItem(user, { dishId: 'D0001', quantity: 2 });
    expect((await h.service.previewOrder(user)).status).toBe('ready');
  });

  it('blocks at place if a price rise breaks the cap', async () => {
    const user = await h.newUser();
    const { price } = await h.dish('D0005');
    await h.service.addToCart(user, { dishId: 'D0005', maxTotal: price });
    const { confirmationId } = await h.service.previewOrder(user);
    await setPrice(h, 'D0005', price + 1);
    await refusal(h.service.placeOrder(user, { confirmationId }), 'EXCEEDS_MAX_TOTAL');
    await setPrice(h, 'D0005', price);
  });

  it('keeps the cap when omitted, and removes it only when told null', async () => {
    const user = await h.newUser();
    await h.service.addToCart(user, { dishId: 'D0001', maxTotal: 400 });
    await refusal(h.service.addToCart(user, { dishId: 'D0001' }), 'EXCEEDS_MAX_TOTAL');
    expect((await h.service.previewOrder(user)).cart.maxTotal).toBe(400);
    const more = await h.service.addToCart(user, { dishId: 'D0001', maxTotal: null });
    expect(more).toMatchObject({ maxTotal: null, items: [{ quantity: 2 }] });

    await refusal(h.service.previewOrder(user, { maxTotal: 100 }), 'EXCEEDS_MAX_TOTAL');
    await refusal(h.service.previewOrder(user), 'EXCEEDS_MAX_TOTAL');
    expect((await h.service.previewOrder(user, { maxTotal: null })).cart.maxTotal).toBeNull();
  });
});

describe('allergies stated for one cart', () => {
  // R019: D0451 is veg without peanut, D0454 is tagged peanut.
  it('block the dish that is added, together with the profile ones', async () => {
    const user = await h.newUser({ allergens: ['shellfish'] });
    const error = await refusal(
      h.service.addToCart(user, { dishId: 'D0454', excludeAllergens: ['moongfali'] }),
      'ALLERGEN_CONFLICT',
    );
    expect(error.message).toContain('moongfali');
    expect((await h.service.viewCart(user)).excludeAllergens).toEqual([]);
  });

  it('are remembered until the cart is emptied, and never touch the profile', async () => {
    const user = await h.newUser();
    const cart = await h.service.addToCart(user, {
      dishId: 'D0451',
      excludeAllergens: ['Peanuts', 'sesame'],
    });
    expect(cart.excludeAllergens).toEqual(['peanuts', 'sesame']);
    expect(cart.items[0]!.allergenNote).toContain('Unverified for sesame');
    await refusal(h.service.addToCart(user, { dishId: 'D0454' }), 'ALLERGEN_CONFLICT');
    await h.service.clearCart(user);
    expect((await h.service.addToCart(user, { dishId: 'D0454' })).items).toHaveLength(1);
  });

  it('are checked again at preview and at ordering, for dishes already in the cart', async () => {
    const user = await h.newUser();
    await h.service.addToCart(user, { dishId: 'D0454' });
    const { confirmationId } = await h.service.previewOrder(user);
    const cart = await h.service.addToCart(user, { dishId: 'D0451', excludeAllergens: ['peanut'] });
    expect(cart.blockers.map((b) => b.code)).toEqual(['ALLERGEN_CONFLICT']);
    await refusal(h.service.previewOrder(user), 'ALLERGEN_CONFLICT');
    // The rules run before the confirmation is looked at.
    await refusal(h.service.placeOrder(user, { confirmationId }), 'ALLERGEN_CONFLICT');
    await refusal(h.service.updateCartItem(user, { dishId: 'D0454', quantity: 2 }), 'ALLERGEN_CONFLICT');
    await h.service.updateCartItem(user, { dishId: 'D0454', quantity: 0 });
    expect((await h.service.previewOrder(user)).status).toBe('ready');
  });
});

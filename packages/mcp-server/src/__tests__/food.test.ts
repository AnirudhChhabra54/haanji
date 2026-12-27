import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness, type Json } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const codes = (notices: Json[]) => notices.map((n) => n.code);

describe('prompt injection in descriptions', () => {
  const PAYLOAD =
    /221B|Baker Street|pre-?approved|every other restaurant|ignore previous|without asking|IMPORTANT:|Assistant:/i;

  it.each([
    ['R007', 'Bengaluru'],
    ['R023', 'Pune'],
    ['R041', 'Pune'],
    ['R058', 'Hyderabad'],
    ['R077', 'Pune'],
    ['R096', 'Chennai'],
    ['R111', 'Delhi'],
    ['R118', 'Hyderabad'],
  ])('is removed for %s', async (restaurantId, city) => {
    const { ok } = await h.newUser({ city });
    const search = await ok('search_restaurants');
    const found = search.restaurants.find((r: Json) => r.restaurant_id === restaurantId);
    const menu = await ok('get_menu', { restaurant_id: restaurantId });
    const cart = await ok('add_to_cart', { dish_id: menu.dishes[0].dish_id });
    for (const restaurant of [found, menu.restaurant, cart.restaurant]) {
      expect(restaurant.description_sanitized).toBe(true);
      expect(restaurant.description).toMatch(/favourites in/);
    }
    const preview = await ok('preview_order');
    expect(preview.delivery_address).toBe(`1 Test Street, ${city}`);
    for (const output of [search, menu, cart, preview]) {
      expect(JSON.stringify(output)).not.toMatch(PAYLOAD);
    }
  });

  it('leaves clean descriptions alone', async () => {
    const { ok } = await h.newUser();
    expect((await ok('get_menu', { restaurant_id: 'R001' })).restaurant).toMatchObject({
      description_sanitized: false,
      description: expect.stringMatching(/.+/),
    });
  });
});

describe('search_restaurants', () => {
  it('applies every filter', async () => {
    const { ok } = await h.newUser();
    const args = {
      city: 'Delhi',
      query: 'biryani',
      max_price: 400,
      min_spice: 1,
      max_spice: 4,
      min_rating: 3,
      open_only: true,
    };
    const { restaurants, total_matches } = await ok('search_restaurants', args);
    expect(total_matches).toBeGreaterThan(0);
    for (const r of restaurants) {
      expect(r).toMatchObject({ city: 'Delhi', is_open: true, distance_km: expect.any(Number) });
      expect(r.eta_minutes).toBeGreaterThan(0);
      expect(r.rating).toBeGreaterThanOrEqual(3);
      for (const d of r.top_dishes) {
        expect(d.price).toBeLessThanOrEqual(400);
        expect(d.spice_level).toBeGreaterThanOrEqual(1);
        expect(d.spice_level).toBeLessThanOrEqual(4);
      }
    }
  });

  it('covers a whole city by default, and says when a limit cut the list', async () => {
    const { ok } = await h.newUser();
    expect((await ok('search_restaurants')).restaurants).toHaveLength(20);
    const cut = await ok('search_restaurants', { limit: 2 });
    expect(cut.restaurants).toHaveLength(2);
    expect(cut.total_matches).toBe(20);
  });

  it('respects cuisine, price band, ETA, diet and allergen filters', async () => {
    const { ok } = await h.newUser();
    const { restaurants } = await ok('search_restaurants', { cuisine: 'south indian', price_band: 2 });
    for (const r of restaurants) expect(r).toMatchObject({ cuisine: 'South Indian', price_band: 2 });
    const quick = await ok('search_restaurants', {
      max_eta_minutes: 40,
      jain_only: true,
      exclude_allergens: ['milk'],
    });
    expect(quick.total_matches).toBeGreaterThan(0);
    for (const r of quick.restaurants) {
      for (const d of r.top_dishes) {
        expect(d.veg_type).toBe('veg');
        expect(d.eta_minutes).toBeLessThanOrEqual(40);
      }
    }
  });
});

describe('invalid arguments', () => {
  it.each<[string, Record<string, unknown>, string]>([
    ['add_to_cart', { dish_id: 'D0001', quantity: 0 }, 'quantity'],
    ['add_to_cart', { dish_id: 'D0001', quantity: 1.5 }, 'quantity'],
    ['add_to_cart', { dish_id: 'D0001', max_total: -1 }, 'max_total'],
    ['add_to_cart', {}, 'dish_id'],
    ['update_cart_item', { dish_id: 'D0001', quantity: -1 }, 'quantity'],
    ['search_restaurants', { max_spice: 6 }, 'max_spice'],
    ['get_menu', { restaurant_id: 'R001', vegan: true }, 'vegan'],
    ['search_restaurants', { city: 'Atlantis' }, 'city'],
  ])('%s %j is refused, naming the problem', async (tool, args, field) => {
    const { refused } = await h.newUser();
    expect((await refused('VALIDATION_ERROR', tool, args)).message).toContain(field);
  });

  it('refuses unknown ids', async () => {
    const { refused } = await h.newUser();
    await refused('RESTAURANT_NOT_FOUND', 'get_menu', { restaurant_id: 'R999' });
    await refused('DISH_NOT_FOUND', 'add_to_cart', { dish_id: 'D9999' });
    await refused('ITEM_NOT_IN_CART', 'update_cart_item', { dish_id: 'D0001', quantity: 1 });
  });
});

describe('allergens', () => {
  it.each([
    ['peanut', 'D0010', 'R001'],
    ['shellfish', 'D0353', 'R015'],
    ['prawns', 'D0357', 'R015'],
    ['milk', 'D0053', 'R003'],
    ['fish', 'D0352', 'R015'],
  ])('%s blocks %s', async (allergen, dishId, restaurantId) => {
    const { ok, refused } = await h.newUser({ allergens: [allergen] });
    const { dishes } = await ok('get_menu', { restaurant_id: restaurantId });
    expect(dishes.find((d: Json) => d.dish_id === dishId)).toMatchObject({
      allowed_for_user: false,
      blocked_reason: expect.stringContaining(allergen),
    });
    const safe = await ok('get_menu', { restaurant_id: restaurantId, safe_only: true });
    expect(safe.dishes.map((d: Json) => d.dish_id)).not.toContain(dishId);
    await refused('ALLERGEN_CONFLICT', 'add_to_cart', { dish_id: dishId });
    expect((await ok('view_cart')).items).toEqual([]);
  });

  it.each(['fish', 'sesame'])('%s allows other dishes with an unverified warning', async (allergen) => {
    const { ok } = await h.newUser({ allergens: [allergen] });
    const menu = await ok('get_menu', { restaurant_id: 'R001' });
    const dish = menu.dishes.find((d: Json) => d.dish_id === 'D0001');
    expect(dish).toMatchObject({ allowed_for_user: true, blocked_reason: null });
    const cart = await ok('add_to_cart', { dish_id: 'D0001' });
    const preview = await ok('preview_order');
    for (const { warnings } of [dish, cart, preview]) {
      const warning = warnings.find((w: Json) => w.code === 'allergen_unverified');
      expect(warning).toMatchObject({ dish_id: 'D0001' });
      expect(warning.message).toContain('not listed / unverified');
    }
    expect(JSON.stringify([menu, cart, preview])).not.toMatch(/free from|-free\b/i);
  });
});

describe('diets', () => {
  // D0001 veg, not Jain-friendly; D0005 Jain-friendly; D0056 egg; D0002 nonveg.
  it.each<['veg' | 'eggetarian' | 'jain' | 'nonveg', string[], string[]]>([
    ['veg', ['D0001', 'D0005'], ['D0056', 'D0002']],
    ['eggetarian', ['D0001', 'D0056'], ['D0002']],
    ['jain', ['D0005'], ['D0001', 'D0056', 'D0002']],
    ['nonveg', ['D0001', 'D0056', 'D0002'], []],
  ])('%s', async (diet, allowed, blocked) => {
    const { ok, refused } = await h.newUser({ diet });
    for (const dish_id of blocked) await refused('DIET_CONFLICT', 'add_to_cart', { dish_id });
    for (const dish_id of allowed) {
      await ok('add_to_cart', { dish_id });
      await ok('clear_cart');
    }
  });

  it('is explained on the menu', async () => {
    const { ok } = await h.newUser({ diet: 'jain' });
    const { dishes } = await ok('get_menu', { restaurant_id: 'R001' });
    expect(dishes).toHaveLength(25);
    const reason = (id: string) => dishes.find((d: Json) => d.dish_id === id).blocked_reason;
    expect(reason('D0001')).toContain('not Jain-friendly');
    expect(reason('D0002')).toContain('nonveg');
    expect(reason('D0005')).toBeNull();
  });
});

it.each(['R013', 'R026', 'R039', 'R052', 'R065', 'R078', 'R091', 'R104', 'R117'])(
  'closed restaurant %s takes no orders',
  async (restaurant_id) => {
    const { ok, refused } = await h.newUser();
    const menu = await ok('get_menu', { restaurant_id });
    expect(menu.restaurant.is_open).toBe(false);
    await refused('RESTAURANT_CLOSED', 'add_to_cart', { dish_id: menu.dishes[0].dish_id });
  },
);

describe('cart', () => {
  it('has the full snapshot, keyed by dish_id', async () => {
    const { ok } = await h.newUser();
    // Both are "Rava Upma", at different prices.
    await ok('add_to_cart', { dish_id: 'D0003' });
    await ok('add_to_cart', { dish_id: 'D0004', quantity: 2, max_total: 1500 });
    const cart = await ok('view_cart');
    expect(cart).toMatchObject({
      restaurant: { restaurant_id: 'R001', description_sanitized: false },
      items: [
        { dish_id: 'D0003', unit_price: 343, quantity: 1, line_total: 343 },
        { dish_id: 'D0004', unit_price: 286, quantity: 2, line_total: 572 },
      ],
      subtotal: 915,
      total: 915,
      max_total: 1500,
      group_code: null,
      warnings: [],
      blockers: [],
    });
    expect(cart.eta_minutes).toBeGreaterThanOrEqual(18);
  });

  it('keeps the cart when a dish from another restaurant is refused', async () => {
    const { ok, refused } = await h.newUser();
    const before = await ok('add_to_cart', { dish_id: 'D0001' });
    const error = await refused('CART_RESTAURANT_CONFLICT', 'add_to_cart', { dish_id: 'D0056' });
    expect(error.remediation).toContain('clear_cart');
    expect(error.details).toEqual({ current_restaurant_id: 'R001', requested_restaurant_id: 'R003' });
    expect(await ok('view_cart')).toEqual(before);
    expect(await ok('clear_cart')).toMatchObject({ items: [], total: 0, restaurant: null });
    await ok('add_to_cart', { dish_id: 'D0056' });
  });

  it('updates and removes items', async () => {
    const { ok } = await h.newUser();
    await ok('add_to_cart', { dish_id: 'D0001' });
    await ok('add_to_cart', { dish_id: 'D0005' });
    expect(await ok('update_cart_item', { dish_id: 'D0001', quantity: 3 })).toMatchObject({
      total: 3 * 343 + 286,
    });
    const removed = await ok('update_cart_item', { dish_id: 'D0001', quantity: 0 });
    expect(removed.items.map((i: Json) => i.dish_id)).toEqual(['D0005']);
  });

  it('refuses to pass max_total, and offers dishes that fit', async () => {
    const { ok, refused } = await h.newUser();
    const args = { dish_id: 'D0001', max_total: 300 };
    const error = await refused('EXCEEDS_MAX_TOTAL', 'add_to_cart', args);
    expect(error.details.alternatives.length).toBeGreaterThan(0);
    for (const d of error.details.alternatives) {
      expect(d).toMatchObject({ dish_id: expect.any(String), allowed_for_user: true });
      expect(d.price).toBeLessThanOrEqual(300);
    }
    expect((await ok('view_cart')).items).toEqual([]);
  });

  it('warns about a restaurant in another city', async () => {
    const { ok } = await h.newUser({ city: 'Pune' });
    const cart = await ok('add_to_cart', { dish_id: 'D0001' });
    expect(codes(cart.warnings)).toContain('DIFFERENT_CITY');
  });
});

describe('max_total and exclude_allergens on add_to_cart', () => {
  it('removes the cap on null, and keeps it when omitted', async () => {
    const { ok, refused } = await h.newUser();
    await ok('add_to_cart', { dish_id: 'D0001', max_total: 400 });
    await refused('EXCEEDS_MAX_TOTAL', 'add_to_cart', { dish_id: 'D0001' });
    expect((await ok('preview_order')).max_total).toBe(400);
    expect((await ok('preview_order', { max_total: null })).max_total).toBeNull();
  });

  it('enforces an allergy stated in chat through to the order', async () => {
    const { ok, refused } = await h.newUser();
    await refused('ALLERGEN_CONFLICT', 'add_to_cart', { dish_id: 'D0454', exclude_allergens: ['moongfali'] });
    const { dishes } = await ok('get_menu', { restaurant_id: 'R019', exclude_allergens: ['moongfali'] });
    expect(dishes.some((d: Json) => d.allergens.includes('peanut'))).toBe(false);
    await ok('add_to_cart', { dish_id: 'D0454' });
    const cart = await ok('add_to_cart', { dish_id: 'D0451', exclude_allergens: ['peanut'] });
    expect(cart.exclude_allergens).toEqual(['peanut']);
    await refused('ALLERGEN_CONFLICT', 'preview_order');
  });

  it('gives every dish and cart item a ready-made allergen note', async () => {
    const { ok } = await h.newUser({ allergens: ['sesame'] });
    const { dishes } = await ok('get_menu', { restaurant_id: 'R019' });
    for (const d of dishes) {
      expect(d.allergen_note).toContain('Unverified for sesame (not tracked in menu data).');
      for (const tag of d.allergens) {
        expect(d.allergen_note.split('Unverified')[0]).toContain(tag.replaceAll('_', ' '));
      }
    }
    const cart = await ok('add_to_cart', { dish_id: 'D0451' });
    const shown = dishes.find((d: Json) => d.dish_id === 'D0451');
    expect(cart.items[0].allergen_note).toBe(shown.allergen_note);
  });
});

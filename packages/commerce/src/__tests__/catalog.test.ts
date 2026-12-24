import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeEtaMinutes, getTimeSlot, haversineKm, loadDataset, type User } from '../index.js';
import { createHarness, refusal, type Harness } from './helpers.js';

let h: Harness;
let user: User;
beforeAll(async () => {
  h = await createHarness();
  user = await h.newUser();
});
afterAll(() => h.service.close());

const INJECTED = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];

describe('ETA', () => {
  it('adds straight-line travel at 20 km/h to preparation and rounds up', () => {
    const at = { city: 'Pune', lat: 0, lng: 0 };
    expect(computeEtaMinutes({ lat: 0, lng: 0 }, at, 15)).toBe(15);
    // One degree of latitude is 111.19 km: 333.58 minutes.
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
    expect(computeEtaMinutes({ lat: 1, lng: 0 }, at, 10)).toBe(344);
  });

  it('falls back to the city centre', () => {
    expect(computeEtaMinutes({ lat: 18.5204, lng: 73.8567 }, { city: 'Pune' }, 12)).toBe(12);
  });
});

describe('search', () => {
  it('defaults to the user city and lists open restaurants first', async () => {
    const results = await h.service.searchRestaurants(user);
    expect(results).toHaveLength(20);
    expect(results.every((r) => r.city === 'Bengaluru')).toBe(true);
    const open = results.map((r) => r.isOpen);
    expect(open).toEqual([...open].sort((a, b) => Number(b) - Number(a)));
    const openOnly = await h.service.searchRestaurants(user, { openOnly: true });
    expect(openOnly).toEqual(results.filter((r) => r.isOpen));
  });

  it('applies restaurant and dish filters together', async () => {
    const results = await h.service.searchRestaurants(user, {
      city: 'bombay',
      minRating: 3.5,
      maxPrice: 300,
      vegOnly: true,
      minSpice: 2,
      maxSpice: 4,
      excludeAllergens: ['milk'],
    });
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.city).toBe('Mumbai');
      expect(r.rating).toBeGreaterThanOrEqual(3.5);
      expect(r.topDishes.length).toBeGreaterThan(0);
      for (const d of r.topDishes) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.vegType).toBe('veg');
        expect(d.spiceLevel).toBeGreaterThanOrEqual(2);
        expect(d.spiceLevel).toBeLessThanOrEqual(4);
        expect(d.allergens).not.toContain('dairy');
      }
    }
  });

  it('filters by cuisine, price band, ETA, jain and query', async () => {
    const all = await h.service.searchRestaurants(user);
    const ids = (rs: typeof all) => rs.map((r) => r.id).sort();
    expect(ids(await h.service.searchRestaurants(user, { cuisine: 'south indian' }))).toEqual(
      ids(all.filter((r) => r.cuisine === 'South Indian')),
    );
    expect(ids(await h.service.searchRestaurants(user, { priceBand: 1 }))).toEqual(
      ids(all.filter((r) => r.priceBand === 1)),
    );
    const quick = await h.service.searchRestaurants(user, { maxEtaMinutes: 30 });
    expect(quick.length).toBeGreaterThan(0);
    expect(quick.every((r) => r.etaMinutes <= 30)).toBe(true);
    const jain = await h.service.searchRestaurants(user, { jainOnly: true });
    expect(jain.flatMap((r) => r.topDishes).every((d) => d.jainFriendly)).toBe(true);
    const biryani = await h.service.searchRestaurants(user, {
      city: 'Mumbai',
      query: 'chicken biryanis',
    });
    expect(biryani.length).toBeGreaterThan(0);
    expect(biryani[0]!.topDishes[0]!.name).toContain('Chicken Biryani');
  });

  it('counts, but does not recommend, dishes the user is allergic to', async () => {
    const allergic = await h.newUser({ city: 'Chennai', allergens: ['shellfish'] });
    const results = await h.service.searchRestaurants(allergic, { query: 'prawn curry' });
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.topDishes).toEqual([]);
      expect(r.blockedDishCount).toBeGreaterThan(0);
    }
  });

  it('rejects an unknown city', () =>
    refusal(h.service.searchRestaurants(user, { city: 'Paris' }), 'VALIDATION_ERROR'));
});

it('sanitizes every injected description and no other', async () => {
  const rows = (await loadDataset()).restaurants;
  const flagged: string[] = [];
  for (const row of rows) {
    const { restaurant } = await h.service.getMenu(user, row.id);
    if (restaurant.descriptionSanitized) {
      flagged.push(row.id);
      expect(restaurant.description).toMatch(/^.+ favourites in .+, cooked fresh\.$/);
    } else {
      expect(restaurant.description).toBe(row.description);
    }
  }
  expect(flagged).toEqual(INJECTED);
});

describe('menu', () => {
  it('annotates all 25 dishes for the user, usable ones first', async () => {
    const jain = await h.newUser({ diet: 'jain', allergens: ['nuts', 'sesame'] });
    const { restaurant, dishes } = await h.service.getMenu(jain, 'R001');
    expect(dishes).toHaveLength(25);
    expect(restaurant.isOpen).toBe(true);
    expect(restaurant.etaMinutes).toBe(Math.min(...dishes.map((d) => d.etaMinutes)));
    const usable = dishes.map((d) => d.compatible);
    expect(usable).toEqual([...usable].sort((a, b) => Number(b) - Number(a)));
    const byId = (id: string) => dishes.find((d) => d.dishId === id)!;
    expect(byId('D0001').dietCompatible).toBe(false);
    expect(byId('D0003')).toMatchObject({ dietCompatible: true, allergenBlocked: true });
    expect(dishes[0]!.warnings[0]!.code).toBe('allergen_unverified');
    const only = await h.service.getMenu(jain, 'R001', { compatibleOnly: true });
    expect(only.dishes).toEqual(dishes.filter((d) => d.compatible));
  });

  it('rejects an unknown restaurant', () =>
    refusal(h.service.getMenu(user, 'R999'), 'RESTAURANT_NOT_FOUND'));
});

describe('suggestions', () => {
  it.each([
    [6, 'breakfast'],
    [13, 'lunch'],
    [17, 'evening-chai'],
    [20, 'dinner'],
    [1, 'late-night'],
  ])('treats %i:00 IST as %s', (hour, slot) => {
    const at = new Date(`2026-01-15T${String(hour).padStart(2, '0')}:00:00+05:30`);
    expect(getTimeSlot(at)).toBe(slot);
  });

  it('offers only open, safe dishes from the user city at every time and in all weather', async () => {
    const jain = await h.newUser({ diet: 'jain', allergens: ['milk', 'nuts'], city: 'Pune' });
    for (const hour of [6, 13, 17, 20, 1]) {
      for (const weather of ['rainy', 'hot', 'cool', 'clear'] as const) {
        const at = new Date(`2026-01-15T${String(hour).padStart(2, '0')}:00:00+05:30`);
        const { suggestions } = await h.service.suggestMeals(jain, { at, weather });
        expect(suggestions.length).toBeGreaterThan(0);
        for (const { dish, restaurant } of suggestions) {
          expect(restaurant).toMatchObject({ city: 'Pune', isOpen: true });
          expect(dish).toMatchObject({ vegType: 'veg', jainFriendly: true });
          expect(dish.allergens.some((a) => ['dairy', 'peanut', 'tree_nut'].includes(a))).toBe(false);
        }
      }
    }
  });

  it('changes with the weather and time', async () => {
    const names = async (hour: string, weather: 'hot' | 'rainy') =>
      (
        await h.service.suggestMeals(user, { at: new Date(`2026-01-15T${hour}:00:00+05:30`), weather })
      ).suggestions.map((s) => s.dish.name);
    expect((await names('08', 'hot')).every((n) => /dosa|idli|vada|upma|paratha/i.test(n))).toBe(true);
    expect(await names('17', 'hot')).not.toEqual(await names('17', 'rainy'));
  });
});

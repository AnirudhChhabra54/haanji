import { beforeAll, describe, expect, it } from 'vitest';
import { toPublicDish, toPublicRestaurant } from '../catalog.js';
import {
  explainDishRecommendation,
  getDishCompatibility,
  loadDataset,
  negotiateConstraints,
  type Diet,
  type DishRow,
  type ExplainDishInput,
  type NegotiationCandidate,
  type NegotiationConstraints,
  type RestaurantRow,
} from '../index.js';

let data: { restaurants: RestaurantRow[]; dishes: DishRow[] };
let rows: Map<string, DishRow>;
beforeAll(async () => {
  data = await loadDataset();
  rows = new Map(data.dishes.map((d) => [d.id, d]));
});

/** Every dish in the city, closed restaurants included. */
function inCity(city: string): NegotiationCandidate[] {
  const user = { city, diet: 'nonveg' as Diet, allergens: [] };
  const restaurants = new Map(
    data.restaurants.filter((r) => r.city === city).map((r) => [r.id, r]),
  );
  return data.dishes.flatMap((d) => {
    const restaurant = restaurants.get(d.restaurantId);
    return restaurant
      ? [{ dish: toPublicDish(d, restaurant, user), restaurant: toPublicRestaurant(restaurant, user) }]
      : [];
  });
}

const negotiate = (candidates: NegotiationCandidate[], constraints: NegotiationConstraints) =>
  negotiateConstraints({ candidates, constraints });
const itemsOf = (result: ReturnType<typeof negotiate>) => result.suggestions.flatMap((s) => s.items);

function candidate(
  id: string,
  dish: Partial<NegotiationCandidate['dish']> = {},
  restaurant: Partial<NegotiationCandidate['restaurant']> = {},
): NegotiationCandidate {
  return {
    dish: {
      dishId: id,
      name: 'Paneer Pizza',
      vegType: 'veg',
      jainFriendly: true,
      allergens: [],
      price: 90,
      etaMinutes: 9,
      ...dish,
    },
    restaurant: { id: `R-${id}`, name: 'Test Kitchen', cuisine: 'Italian', isOpen: true, ...restaurant },
  };
}

describe('"Jain pizza under ₹100 in 10 minutes"', () => {
  const ask: NegotiationConstraints = {
    diet: 'jain',
    allergens: [],
    query: 'pizza',
    maxTotal: 100,
    maxEtaMinutes: 10,
  };

  it('offers the nearest Jain dishes with exact deltas, and asks before raising the budget', () => {
    const candidates = inCity('Mumbai');
    const result = negotiate(candidates, ask);
    expect(result.exactMatchCount).toBe(0);
    expect(result.conflictingConstraints).toEqual(['maxEtaMinutes', 'maxTotal', 'query']);
    expect(result.neverRelaxed).toEqual(['diet', 'allergens', 'closed_restaurant']);
    expect(result.suggestions).toHaveLength(1);
    const [suggestion] = result.suggestions;
    expect(suggestion!.relaxed).toBe('maxEtaMinutes+maxTotal+query');
    expect(suggestion!.requiresUserPermission).toBe(true);
    expect(suggestion!.explanation).toContain('₹100 budget (only with your permission)');
    expect(suggestion!.items).toHaveLength(3);
    for (const item of suggestion!.items) {
      const row = rows.get(item.dishId)!;
      expect(row).toMatchObject({ name: item.name, price: item.price, vegType: 'veg', jainFriendly: true });
      expect(item.deltaPrice).toBe(row.price - 100);
      expect(item.deltaEtaMinutes).toBe(item.etaMinutes - 10);
    }

    const distance = (d: { price: number; etaMinutes: number }) =>
      (d.price - 100) / 100 + (d.etaMinutes - 10) / 10;
    const nearest = candidates
      .filter((c) => c.restaurant.isOpen && c.dish.vegType === 'veg' && c.dish.jainFriendly)
      .map((c) => distance(c.dish))
      .sort((a, b) => a - b)
      .slice(0, 3);
    expect(suggestion!.items.map(distance)).toEqual(nearest);
  });

  it('leaves the budget alone in a city that has Jain dishes for ₹100', () => {
    const result = negotiate(inCity('Bengaluru'), ask);
    expect(result.conflictingConstraints).toEqual(['maxEtaMinutes', 'query']);
    expect(result.suggestions.map((s) => s.requiresUserPermission)).toEqual([false]);
    for (const item of itemsOf(result)) {
      expect(item.price).toBeLessThanOrEqual(100);
      expect(item).not.toHaveProperty('deltaPrice');
    }
  });
});

describe('negotiateConstraints', () => {
  const base: NegotiationConstraints = { diet: 'veg', allergens: [] };

  it('counts exact matches and suggests nothing when there are some', () => {
    const result = negotiate([candidate('A'), candidate('B', { price: 101 })], {
      ...base,
      maxTotal: 100,
      maxEtaMinutes: 10,
      cuisine: 'italian',
      query: 'pizzas',
    });
    expect(result).toMatchObject({
      exactMatchCount: 1,
      conflictingConstraints: [],
      suggestions: [],
    });
  });

  it('treats limits as inclusive', () => {
    const at = candidate('A', { price: 100, etaMinutes: 10 });
    expect(negotiate([at], { ...base, maxTotal: 100, maxEtaMinutes: 10 }).exactMatchCount).toBe(1);
  });

  it('reports each blocking constraint, and needs permission only for the budget', () => {
    const result = negotiate(
      [
        candidate('PRICE', { price: 120 }),
        candidate('ETA', { etaMinutes: 14 }),
        candidate('CUISINE', {}, { cuisine: 'Chinese' }),
      ],
      { ...base, maxTotal: 100, maxEtaMinutes: 10, cuisine: 'Italian' },
    );
    expect(result.conflictingConstraints).toEqual(['cuisine', 'maxEtaMinutes', 'maxTotal']);
    expect(
      result.suggestions.map((s) => [s.relaxed, s.requiresUserPermission, s.items[0]!.dishId]),
    ).toEqual([
      ['cuisine', false, 'CUISINE'],
      ['maxEtaMinutes', false, 'ETA'],
      ['maxTotal', true, 'PRICE'],
    ]);
    expect(result.suggestions[1]!.items[0]).toMatchObject({ deltaEtaMinutes: 4 });
    expect(result.suggestions[1]!.items[0]).not.toHaveProperty('deltaPrice');
    expect(result.suggestions[2]!.items[0]).toMatchObject({ deltaPrice: 20 });
  });

  it('never relaxes more than it has to', () => {
    const result = negotiate(
      [candidate('ETA', { etaMinutes: 14 }), candidate('BOTH', { etaMinutes: 11, price: 101 })],
      { ...base, maxTotal: 100, maxEtaMinutes: 10 },
    );
    expect(result.conflictingConstraints).toEqual(['maxEtaMinutes']);
    expect(itemsOf(result).map((i) => i.dishId)).toEqual(['ETA']);
  });

  it('keeps the dish that was asked for when it exists', () => {
    const result = negotiate(
      [candidate('PIZZA', { price: 150 }), candidate('DOSA', { name: 'Masala Dosa' })],
      { ...base, maxTotal: 100, query: 'pizza' },
    );
    expect(result.conflictingConstraints).toEqual(['maxTotal']);
    expect(itemsOf(result).map((i) => i.dishId)).toEqual(['PIZZA']);
  });

  it('gives the same answer whatever the order of the candidates', () => {
    const candidates = inCity('Mumbai');
    const ask: NegotiationConstraints = { ...base, maxTotal: 120, maxEtaMinutes: 12 };
    expect(negotiate([...candidates].reverse(), ask)).toEqual(negotiate(candidates, ask));
  });
});

describe('hard limits', () => {
  const impossible = { query: 'pizza', maxTotal: 1, maxEtaMinutes: 1, cuisine: 'Italian' };

  it.each<[Diet, string[]]>([
    ['veg', []],
    ['jain', []],
    ['eggetarian', []],
    ['nonveg', ['moongfali']],
    ['nonveg', ['peanut']],
    ['veg', ['doodh', 'gehun']],
    ['jain', ['kaju', 'moongphali']],
  ])('holds for %s with allergens %j in every city', (diet, allergens) => {
    const openIds = new Set(data.restaurants.filter((r) => r.isOpen).map((r) => r.id));
    for (const city of ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune']) {
      const items = itemsOf(negotiate(inCity(city), { diet, allergens, ...impossible }));
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        expect(getDishCompatibility(rows.get(item.dishId)!, { diet, allergens }).compatible).toBe(true);
        expect(openIds.has(item.restaurantId)).toBe(true);
      }
    }
  });

  it.each<[string, NegotiationCandidate, Diet, string[]]>([
    ['egg for veg', candidate('X', { vegType: 'egg' }), 'veg', []],
    ['non-Jain for jain', candidate('X', { jainFriendly: false }), 'jain', []],
    ['meat for eggetarian', candidate('X', { vegType: 'nonveg' }), 'eggetarian', []],
    ['peanut for moongfali', candidate('X', { allergens: ['peanut'] }), 'nonveg', ['moongfali']],
    ['peanut for peanut', candidate('X', { allergens: ['peanut'] }), 'nonveg', ['peanut']],
    ['a closed restaurant', candidate('X', {}, { isOpen: false }), 'nonveg', []],
  ])('offers nothing rather than %s', (_, only, diet, allergens) => {
    // Once as a perfect match otherwise, and once with everything else to relax.
    for (const soft of [{}, impossible]) {
      expect(negotiate([only], { diet, allergens, ...soft })).toMatchObject({
        exactMatchCount: 0,
        conflictingConstraints: [],
        suggestions: [],
      });
    }
  });
});

describe('explainDishRecommendation', () => {
  const explain = (
    dish: Partial<ExplainDishInput['dish']> = {},
    constraints: Partial<ExplainDishInput['constraints']> = {},
    isOpen = true,
  ) =>
    explainDishRecommendation({
      dish: {
        name: 'Paneer Biryani',
        vegType: 'veg',
        jainFriendly: false,
        allergens: ['dairy'],
        price: 249,
        spiceLevel: 3,
        ...dish,
      },
      restaurant: { name: 'Test Kitchen', isOpen, etaMinutes: 25 },
      constraints: { diet: 'veg', allergens: [], ...constraints },
    });

  it('explains a good match with exact budget maths', () => {
    expect(explain({}, { allergens: ['peanut'], maxTotal: 300, preferredSpice: 3 })).toEqual({
      price: 249,
      etaMinutes: 25,
      isOpen: true,
      dietLabel: 'Vegetarian',
      spiceLevel: 3,
      remainingBudget: 51,
      allergenStatus: [
        {
          allergen: 'peanut',
          status: 'not_listed_in_catalogue',
          message: 'No peanut listed in catalogue',
        },
      ],
      reasons: [
        'Vegetarian',
        'Within your ₹300 budget',
        '₹51 remaining',
        'No peanut listed in catalogue',
        'Matches your spice preference',
      ],
      eligible: true,
      blockReasons: [],
    });
  });

  it('tells present, unlisted and unverified allergens apart', () => {
    const result = explain({}, { allergens: ['doodh', 'moongfali', 'sesame', 'none'] });
    expect(result.allergenStatus.map((a) => [a.allergen, a.status])).toEqual([
      ['doodh', 'explicitly_present'],
      ['moongfali', 'not_listed_in_catalogue'],
      ['sesame', 'unverified_not_listed'],
    ]);
    expect(result.allergenStatus[1]!.message).toBe('No peanut listed in catalogue');
    expect(result.allergenStatus[2]!.message).toContain('check with the restaurant');
    expect(result.eligible).toBe(false);
    expect(result.blockReasons).toEqual(['Conflicts with your "doodh" allergy']);
    expect(JSON.stringify(result)).not.toMatch(/\bsafe\b|free (?:from|of)|-free/i);
  });

  it('uses the dish name for untagged allergens, and keeps partly tracked ones unverified', () => {
    const status = (name: string, allergen: string) =>
      explain({ name, vegType: 'nonveg' }, { diet: 'nonveg', allergens: [allergen] }).allergenStatus[0]!
        .status;
    expect(status('Fish Fry', 'fish')).toBe('explicitly_present');
    expect(status('Butter Chicken', 'seafood')).toBe('unverified_not_listed');
  });

  it('blocks closed restaurants, diet conflicts and prices over the budget', () => {
    const result = explain({ vegType: 'nonveg' }, { maxTotal: 200 }, false);
    expect(result).toMatchObject({ eligible: false, isOpen: false, remainingBudget: -49 });
    expect(result.dietLabel).toBe('Non-vegetarian');
    expect(result.blockReasons).toEqual([
      'Test Kitchen is closed',
      'Does not fit your veg diet',
      '₹49 over your ₹200 budget',
    ]);
  });

  it('omits the remaining budget when there is none', () => {
    expect(explain()).not.toHaveProperty('remainingBudget');
    expect(explain({}, { maxTotal: 249 })).toMatchObject({ remainingBudget: 0, eligible: true });
  });

  it('labels Jain-friendly dishes for Jain users', () => {
    expect(explain({ jainFriendly: true }, { diet: 'jain' }).dietLabel).toBe('Jain-friendly');
    expect(explain({}, { diet: 'jain' }).eligible).toBe(false);
  });
});

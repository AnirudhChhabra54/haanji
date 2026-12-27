import { createGuardEngine } from '@haanji/guard';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  cleanAllergens,
  foodRules,
  getDishCompatibility,
  loadDataset,
  resolveAllergen,
  type Diet,
  type DishFacts,
  type DishRow,
} from '../index.js';

let all: DishRow[];
beforeAll(async () => {
  all = (await loadDataset()).dishes;
});

const allowed = (diet: Diet) =>
  all.filter((d) => getDishCompatibility(d, { diet, allergens: [] }).dietCompatible);
const blockedBy = (...allergens: string[]) =>
  all.filter((d) => getDishCompatibility(d, { diet: 'nonveg', allergens }).allergenBlocked);
const tagged = (...tags: string[]) => all.filter((d) => d.allergens.some((a) => tags.includes(a)));

describe('diets', () => {
  it('allows exactly the right dishes for all four diets', () => {
    expect(allowed('veg')).toEqual(all.filter((d) => d.vegType === 'veg'));
    expect(allowed('eggetarian')).toEqual(all.filter((d) => d.vegType !== 'nonveg'));
    expect(allowed('jain')).toEqual(all.filter((d) => d.vegType === 'veg' && d.jainFriendly));
    expect(allowed('nonveg')).toHaveLength(3000);
    expect(allowed('eggetarian').length).toBeGreaterThan(allowed('veg').length);
  });

  it('blocks D0001 for jain but not for veg', () => {
    expect(allowed('jain').some((d) => d.id === 'D0001')).toBe(false);
    expect(allowed('veg').some((d) => d.id === 'D0001')).toBe(true);
  });
});

describe('allergens', () => {
  it.each([
    [['milk', 'lactose', 'butter', 'cheese', 'ghee', 'paneer', 'cream'], ['dairy']],
    [['wheat', 'flour', 'maida', 'barley', 'rye'], ['gluten']],
    [['shrimp', 'prawn', 'prawns', 'crab', 'lobster'], ['shellfish']],
    [['nuts', 'nut'], ['peanut', 'tree_nut']],
    [['peanuts', 'groundnut'], ['peanut']],
    [['treenut', 'tree nuts', 'almond', 'cashew', 'walnut', 'pistachio', 'Tree-Nut'], ['tree_nut']],
    [['eggs'], ['egg']],
    [['soya', 'soybean'], ['soy']],
    [['moongfali', 'mungfali', 'moongphali'], ['peanut']],
    [['kaju', 'badam', 'akhrot', 'pista', 'macadamia'], ['tree_nut']],
    [['doodh', 'dahi', 'malai', 'buttermilk', 'mozzarella'], ['dairy']],
    [['anda', 'ande'], ['egg']],
    [['jhinga'], ['shellfish']],
    [['gehun', 'atta', 'sooji', 'rava'], ['gluten']],
  ])('maps %j to %j', (synonyms, tags) => {
    for (const synonym of synonyms) {
      expect(resolveAllergen(synonym)).toEqual({ tags, keywords: [] });
      expect(blockedBy(synonym)).toEqual(tagged(...tags));
    }
  });

  it.each([
    ['Milk allergy', 'dairy'],
    ['cow milk', 'dairy'],
    ['prawns and crabs', 'shellfish'],
  ])('understands the phrase %j', (phrase, tag) => {
    expect(resolveAllergen(phrase).tags).toEqual([tag]);
  });

  it('blocks Kung Pao Chicken for moongfali', () => {
    const kungPao = blockedBy('moongfali').filter((d) => d.name.startsWith('Kung Pao Chicken'));
    expect(kungPao.length).toBeGreaterThan(0);
    expect(kungPao).toEqual(all.filter((d) => d.name.startsWith('Kung Pao Chicken')));
  });

  it('writes a note that states listed allergens as facts, and calls only untracked ones unverified', () => {
    const custard = all.find((d) => d.name === 'Fruit Custard')!;
    const note = (...allergens: string[]) =>
      getDishCompatibility(custard, { diet: 'veg', allergens }).allergenNote;
    expect(note()).toBe('Listed allergens: dairy.');
    // Peanut is tracked, so there is nothing unverified about it.
    expect(note('peanut')).toBe('Listed allergens: dairy.');
    expect(note('sesame', 'til')).toBe(
      'Listed allergens: dairy. Unverified for sesame, til (not tracked in menu data).',
    );
    const plain = { ...custard, allergens: [] };
    expect(getDishCompatibility(plain, { diet: 'veg', allergens: [] }).allergenNote).toBe(
      'The menu lists no allergens for this dish.',
    );
  });

  it('blocks all 93 Fish Fry dishes, and nothing else, for fish', () => {
    const blocked = blockedBy('fish');
    expect(blocked).toHaveLength(93);
    expect(blocked.every((d) => d.name.startsWith('Fish Fry'))).toBe(true);
  });

  it('does not block Dal Tadka for fish, but says it is unverified', () => {
    const dal: DishFacts = { name: 'Dal Tadka', vegType: 'veg', jainFriendly: false, allergens: [] };
    const result = getDishCompatibility(dal, { diet: 'veg', allergens: ['fish'] });
    expect(result.compatible).toBe(true);
    expect(result.warnings.map((w) => w.code)).toEqual(['allergen_unverified']);
  });

  it.each(['sesame', 'mustard'])('allows %s with an explicit unverified warning', (allergen) => {
    expect(blockedBy(allergen)).toEqual([]);
    for (const dish of all.slice(0, 50)) {
      const { warnings } = getDishCompatibility(dish, { diet: 'nonveg', allergens: [allergen] });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]!.code).toBe('allergen_unverified');
      expect(warnings[0]!.message).toContain('not listed / unverified');
      expect(warnings[0]!.message.toLowerCase()).not.toContain('free from');
    }
  });

  it('matches whole words only', () => {
    const dish: DishFacts = { name: 'Coconut Rice', vegType: 'veg', jainFriendly: true, allergens: [] };
    const blocks = (a: string) =>
      getDishCompatibility(dish, { diet: 'veg', allergens: [a] }).allergenBlocked;
    expect(blocks('nut')).toBe(false);
    expect(blocks('coconuts')).toBe(true);
  });

  it('ignores "none" and duplicates', () => {
    expect(cleanAllergens(['none', '', 'Milk', 'milk ', 'no allergies'])).toEqual(['milk']);
  });
});

it('fails closed when food data is missing', async () => {
  const item = { id: 'X', name: 'Mystery', unitPrice: 10, metadata: {} };
  const decision = await createGuardEngine({ rules: foodRules }).evaluateAdd({
    user: { userId: 'u', attributes: { diet: 'nonveg', allergens: [] } },
    cart: {
      userId: 'u',
      merchantId: 'R',
      lines: [{ item, quantity: 1 }],
      total: 10,
      deliveryAddress: 'x',
      metadata: { isOpen: true },
    },
    candidate: { item, quantity: 1 },
  });
  expect(decision.allowed).toBe(false);
  expect(decision.code).toBe('RULE_ERROR');
});

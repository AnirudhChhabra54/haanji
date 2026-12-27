import type {
  DomainRule,
  GuardCartLine,
  GuardItem,
  GuardViolation,
  GuardWarning,
  RuleContext,
  RuleOutcome,
} from '@haanji/guard';
import { DIETS, VEG_TYPES, type Diet, type VegType } from './db/schema.js';

export const ALLERGEN_TAGS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;
export type AllergenTag = (typeof ALLERGEN_TAGS)[number];

export interface FoodPolicy {
  diet: Diet;
  allergens: string[];
}

/** One person whose policy applies to a cart line. */
export interface Eater extends FoodPolicy {
  name: string;
}

export interface DishFacts {
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
}

const words = (list: string, ...tags: AllergenTag[]): [string, AllergenTag[]][] =>
  list.split(',').map((word) => [word.trim(), tags]);

/** Keys are normalised by `normalizeAllergen`; simple plurals are handled at lookup. */
const SYNONYMS: ReadonlyMap<string, readonly AllergenTag[]> = new Map([
  ...words(
    'dairy, milk, lactose, butter, cheese, ghee, paneer, cream, curd, yogurt, yoghurt, whey, casein, khoya, ' +
      'buttermilk, mozzarella, doodh, dudh, dahi, malai',
    'dairy',
  ),
  ...words('egg, anda, ande', 'egg'),
  ...words('gluten, wheat, flour, maida, barley, rye, gehun, gehu, atta, semolina, sooji, suji, rava', 'gluten'),
  ...words('peanut, groundnut, peanut butter, moongfali, moongphali, mungfali, mungphali', 'peanut'),
  ...words('shellfish, shrimp, prawn, crab, lobster, crustacean, seafood, jhinga, jheenga', 'shellfish'),
  ...words('soy, soya, soybean, soyabean, tofu', 'soy'),
  ...words(
    'tree nut, treenut, almond, cashew, walnut, pistachio, hazelnut, pecan, macadamia, almond milk, ' +
      'kaju, badam, akhrot, pista',
    'tree_nut',
  ),
  ...words('nut', 'peanut', 'tree_nut'),
]);

/** Terms that also need a dish-name check, because no tag covers all of what they mean. */
const EXTRA_KEYWORDS: Record<string, string[]> = { seafood: ['fish'] };

/** Words that carry no meaning inside a phrase such as "cow milk" or "sesame seeds". */
const FILLER = new Set(
  'and the any all free products product seeds seed oil cow'.split(' '),
);

const NO_ALLERGEN = new Set(['', 'none', 'nil', 'no', 'na', 'n/a', 'nothing']);

export function normalizeAllergen(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[_\-\s]+/g, ' ')
    .replace(/\b(?:allergy|allergies|allergic|allergen|intolerance|intolerant)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normalised, de-duplicated list with "none"-style placeholders removed. */
export function cleanAllergens(raw: readonly string[]): string[] {
  return [...new Set(raw.map(normalizeAllergen))].filter((a) => !NO_ALLERGEN.has(a));
}

/** The word itself plus its simple singular forms. */
function singulars(word: string): string[] {
  if (word.endsWith('ss') || !word.endsWith('s')) return [word];
  return [word, word.slice(0, -1), ...(word.endsWith('es') ? [word.slice(0, -2)] : [])];
}

const lookup = (word: string): readonly AllergenTag[] | undefined => {
  for (const form of singulars(word)) {
    const tags = SYNONYMS.get(form);
    if (tags) return tags;
  }
  return undefined;
};

export interface ResolvedAllergen {
  /** Dataset tags that this allergen maps to. */
  tags: AllergenTag[];
  /** Words to look for in the dish name, for allergens the dataset does not tag. */
  keywords: string[];
}

export function resolveAllergen(raw: string): ResolvedAllergen {
  const term = normalizeAllergen(raw);
  if (NO_ALLERGEN.has(term)) return { tags: [], keywords: [] };
  const exact = lookup(term);
  if (exact) return { tags: [...exact], keywords: EXTRA_KEYWORDS[term] ?? [] };
  // "cow milk" or "prawns and fish": pick up any known word, and still check the phrase itself.
  // Coconut milk is not dairy.
  const parts = term.replace(/\bcoconut milk\b/g, 'coconut').split(/[^\p{L}\p{N}]+/u);
  const tags = new Set(parts.flatMap((part) => lookup(part) ?? []));
  const rest = parts.filter((p) => p.length > 2 && !FILLER.has(p) && !lookup(p));
  return { tags: [...tags], keywords: tags.size || rest.length > 0 ? rest : [term] };
}

function nameContains(name: string, keyword: string): boolean {
  const haystack = name.normalize('NFKC').toLowerCase();
  return singulars(keyword).some((form) => {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Whole words only: "nut" must not match "coconut".
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?:e?s)?(?![\\p{L}\\p{N}])`, 'u').test(haystack);
  });
}

export function isDietCompatible(dish: DishFacts, diet: Diet): boolean {
  switch (diet) {
    case 'nonveg':
      return true;
    case 'eggetarian':
      return dish.vegType === 'veg' || dish.vegType === 'egg';
    case 'veg':
      return dish.vegType === 'veg';
    case 'jain':
      return dish.vegType === 'veg' && dish.jainFriendly === true;
    default:
      return false;
  }
}

export interface DishCompatibility {
  /** Neither diet nor allergens rule the dish out. */
  compatible: boolean;
  dietCompatible: boolean;
  allergenBlocked: boolean;
  /** The user's allergens that ruled the dish out. */
  matchedAllergens: string[];
  /** Ready to show: what the menu lists, and which of the user's allergens it does not track. */
  allergenNote: string;
  warnings: GuardWarning[];
}

/** Tagged allergens are facts. Only what the dataset does not track may be called unverified. */
function allergenNote(listed: readonly string[], untracked: readonly string[]): string {
  const names = listed.map((tag) => tag.replaceAll('_', ' ')).join(', ');
  return [
    names ? `Listed allergens: ${names}.` : 'The menu lists no allergens for this dish.',
    ...(untracked.length
      ? [`Unverified for ${[...new Set(untracked)].join(', ')} (not tracked in menu data).`]
      : []),
  ].join(' ');
}

/** The single place where a dish is judged against a diet and allergen list. */
export function getDishCompatibility(
  dish: DishFacts & { id?: string },
  policy: FoodPolicy,
): DishCompatibility {
  const matchedAllergens: string[] = [];
  const untracked: string[] = [];
  const warnings: GuardWarning[] = [];
  for (const allergen of cleanAllergens(policy.allergens)) {
    const { tags, keywords } = resolveAllergen(allergen);
    const matched =
      tags.some((tag) => dish.allergens.includes(tag)) ||
      keywords.some((keyword) => nameContains(dish.name, keyword));
    if (matched) {
      matchedAllergens.push(allergen);
    } else if (keywords.length) {
      untracked.push(...keywords);
      warnings.push({
        code: 'allergen_unverified',
        message: `"${allergen}" is not listed / unverified for ${dish.name}. The restaurant data does not track it, so check with the restaurant.`,
        itemId: dish.id,
      });
    }
  }
  const dietCompatible = isDietCompatible(dish, policy.diet);
  const allergenBlocked = matchedAllergens.length > 0;
  return {
    compatible: dietCompatible && !allergenBlocked,
    dietCompatible,
    allergenBlocked,
    matchedAllergens,
    allergenNote: allergenNote(dish.allergens, untracked),
    warnings,
  };
}

/** Describe a dish to the guard. `eaters` replaces the cart owner's policy for this line. */
export function toGuardItem(
  dish: DishFacts & { id: string; price: number },
  eaters?: Eater[],
): GuardItem {
  const { vegType, jainFriendly, allergens } = dish;
  return {
    id: dish.id,
    name: dish.name,
    unitPrice: dish.price,
    metadata: { vegType, jainFriendly, allergens, ...(eaters?.length ? { eaters } : {}) },
  };
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'string');

// The guard passes metadata as `unknown`. Throwing here makes it block, so bad data fails closed.
function readDish({ item }: GuardCartLine): DishFacts & { id: string } {
  const { vegType, jainFriendly, allergens } = item.metadata;
  if (
    !VEG_TYPES.includes(vegType as VegType) ||
    typeof jainFriendly !== 'boolean' ||
    !isStrings(allergens)
  ) {
    throw new TypeError(`Dish ${item.id} has incomplete food data.`);
  }
  return { id: item.id, name: item.name, vegType: vegType as VegType, jainFriendly, allergens };
}

function readPolicy(value: unknown): FoodPolicy {
  const { diet, allergens } = (value ?? {}) as Partial<FoodPolicy>;
  if (!DIETS.includes(diet as Diet) || !isStrings(allergens)) {
    throw new TypeError('The food policy is incomplete.');
  }
  return { diet: diet as Diet, allergens };
}

interface Check {
  dish: DishFacts & { id: string };
  policy: FoodPolicy;
  /** "Asha's " for group lines, "your " otherwise. */
  whose: string;
}

/**
 * On `add`, only the new line is judged, so an old line cannot block an unrelated dish.
 * Preview and place judge every line.
 */
function checks(ctx: RuleContext): Check[] {
  const lines = ctx.candidate ? [ctx.candidate] : ctx.cart.lines;
  return lines.flatMap((line) => {
    const dish = readDish(line);
    const eaters = line.item.metadata.eaters as Eater[] | undefined;
    if (!eaters) return [{ dish, policy: readPolicy(ctx.user.attributes), whose: 'your' }];
    return eaters.map((eater) => ({ dish, policy: readPolicy(eater), whose: `${eater.name}'s` }));
  });
}

function collect(ctx: RuleContext, judge: (check: Check) => RuleOutcome): RuleOutcome {
  const outcomes = checks(ctx).map(judge);
  return {
    violations: outcomes.flatMap((o) => o.violations ?? []),
    warnings: outcomes.flatMap((o) => o.warnings ?? []),
  };
}

export const restaurantOpenRule: DomainRule = {
  name: 'restaurant-open',
  evaluate({ cart }) {
    // An empty cart has no restaurant; the guard rejects it separately.
    if (cart.lines.length === 0 || cart.metadata?.isOpen === true) return {};
    const violation: GuardViolation = {
      code: 'RESTAURANT_CLOSED',
      message: `${String(cart.metadata?.restaurantName ?? 'This restaurant')} is closed and is not taking orders.`,
      remediation: 'Choose a restaurant that is open.',
    };
    return { violations: [violation] };
  },
};

export const dietRule: DomainRule = {
  name: 'diet',
  evaluate: (ctx) =>
    collect(ctx, ({ dish, policy, whose }) =>
      getDishCompatibility(dish, policy).dietCompatible
        ? {}
        : {
            violations: [
              {
                code: 'DIET_CONFLICT',
                message: `${dish.name} does not fit ${whose} ${policy.diet} diet.`,
                itemId: dish.id,
                remediation: `Choose a dish that fits a ${policy.diet} diet.`,
              },
            ],
          },
    ),
};

export const allergenRule: DomainRule = {
  name: 'allergen',
  evaluate: (ctx) =>
    collect(ctx, ({ dish, policy, whose }) => {
      const { matchedAllergens, warnings } = getDishCompatibility(dish, policy);
      return {
        warnings,
        violations: matchedAllergens.map((allergen) => ({
          code: 'ALLERGEN_CONFLICT',
          message: `${dish.name} conflicts with ${whose} "${allergen}" allergy.`,
          itemId: dish.id,
          remediation: 'Choose a different dish. Allergen blocks cannot be overridden.',
        })),
      };
    }),
};

export const foodRules: DomainRule[] = [restaurantOpenRule, dietRule, allergenRule];

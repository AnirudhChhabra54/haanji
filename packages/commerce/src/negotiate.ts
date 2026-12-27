import { matchesQuery, type PublicDish, type PublicRestaurant } from './catalog.js';
import {
  cleanAllergens,
  getDishCompatibility,
  resolveAllergen,
  type DishFacts,
  type FoodPolicy,
} from './food-policy.js';

export type AllergenStatusKind =
  | 'explicitly_present'
  | 'unverified_not_listed'
  | 'not_listed_in_catalogue';

export interface AllergenStatus {
  /** The user's allergen, normalised. */
  allergen: string;
  status: AllergenStatusKind;
  /** Ready to show. Never claims that a dish is safe. */
  message: string;
}

export interface ExplainDishInput {
  /** A `PublicDish` or a `DishRow`. */
  dish: DishFacts & Pick<PublicDish, 'price' | 'spiceLevel'>;
  restaurant: { name: string; isOpen: boolean; etaMinutes: number };
  constraints: FoodPolicy & {
    /** In rupees, inclusive. */
    maxTotal?: number | null;
    /** 0 (none) to 5 (hottest). */
    preferredSpice?: number | null;
  };
}

export interface DishExplanation {
  price: number;
  etaMinutes: number;
  isOpen: boolean;
  dietLabel: string;
  spiceLevel: number;
  /** Set only with a budget. Negative when the dish costs more than the budget. */
  remainingBudget?: number;
  allergenStatus: AllergenStatus[];
  reasons: string[];
  /** Open, within budget, and allowed by the food policy. */
  eligible: boolean;
  blockReasons: string[];
}

function describeAllergen(dish: DishFacts, policy: FoodPolicy, allergen: string): AllergenStatus {
  if (getDishCompatibility(dish, { ...policy, allergens: [allergen] }).allergenBlocked) {
    return {
      allergen,
      status: 'explicitly_present',
      message: `Conflicts with your "${allergen}" allergy`,
    };
  }
  const { tags, keywords } = resolveAllergen(allergen);
  // A partly tracked allergen, such as seafood, is still unverified.
  if (keywords.length || !tags.length) {
    return {
      allergen,
      status: 'unverified_not_listed',
      message: `Unverified for ${allergen}: not fully tracked in menu data, so check with the restaurant`,
    };
  }
  return {
    allergen,
    status: 'not_listed_in_catalogue',
    message: `No ${tags.map((tag) => tag.replaceAll('_', ' ')).join(' or ')} listed in catalogue`,
  };
}

function dietLabel(dish: DishFacts, policy: FoodPolicy): string {
  if (dish.vegType === 'nonveg') return 'Non-vegetarian';
  if (dish.vegType === 'egg') return 'Contains egg';
  return policy.diet === 'jain' && dish.jainFriendly ? 'Jain-friendly' : 'Vegetarian';
}

export function explainDishRecommendation({
  dish,
  restaurant,
  constraints,
}: ExplainDishInput): DishExplanation {
  const { maxTotal, preferredSpice } = constraints;
  const isOpen = restaurant.isOpen === true;
  const label = dietLabel(dish, constraints);
  const allergenStatus = cleanAllergens(constraints.allergens).map((allergen) =>
    describeAllergen(dish, constraints, allergen),
  );
  const { compatible, dietCompatible } = getDishCompatibility(dish, constraints);
  const remainingBudget = maxTotal == null ? undefined : maxTotal - dish.price;
  const withinBudget = remainingBudget === undefined || remainingBudget >= 0;

  const reasons = [label];
  const blockReasons: string[] = [];
  if (!isOpen) blockReasons.push(`${restaurant.name} is closed`);
  if (!dietCompatible) blockReasons.push(`Does not fit your ${constraints.diet} diet`);
  if (remainingBudget !== undefined) {
    if (withinBudget) {
      reasons.push(`Within your ₹${maxTotal} budget`, `₹${remainingBudget} remaining`);
    } else {
      blockReasons.push(`₹${-remainingBudget} over your ₹${maxTotal} budget`);
    }
  }
  for (const { status, message } of allergenStatus) {
    (status === 'explicitly_present' ? blockReasons : reasons).push(message);
  }
  if (preferredSpice != null && dish.spiceLevel === preferredSpice) {
    reasons.push('Matches your spice preference');
  }

  return {
    price: dish.price,
    etaMinutes: restaurant.etaMinutes,
    isOpen,
    dietLabel: label,
    spiceLevel: dish.spiceLevel,
    ...(remainingBudget === undefined ? {} : { remainingBudget }),
    allergenStatus,
    reasons,
    eligible: isOpen && compatible && withinBudget,
    blockReasons,
  };
}

/** In the order they are reported. */
const RELAXABLE = ['cuisine', 'maxEtaMinutes', 'maxTotal', 'query'] as const;
export type RelaxableConstraint = (typeof RELAXABLE)[number];

export const NEVER_RELAXED = ['diet', 'allergens', 'closed_restaurant'] as const;

export interface NegotiationCandidate {
  dish: DishFacts & Pick<PublicDish, 'dishId' | 'price' | 'etaMinutes'>;
  restaurant: Pick<PublicRestaurant, 'id' | 'name' | 'cuisine' | 'isOpen'>;
}

export interface NegotiationConstraints extends FoodPolicy {
  /** In rupees, inclusive. */
  maxTotal?: number | null;
  maxEtaMinutes?: number | null;
  cuisine?: string | null;
  /** Matched as in catalogue search: every word must appear in the dish, restaurant or cuisine. */
  query?: string | null;
}

export interface NegotiateInput {
  candidates: readonly NegotiationCandidate[];
  constraints: NegotiationConstraints;
}

export interface NegotiatedItem {
  dishId: string;
  name: string;
  restaurantId: string;
  restaurantName: string;
  price: number;
  etaMinutes: number;
  /** Rupees over the budget. Set only when it is exceeded. */
  deltaPrice?: number;
  /** Minutes over the limit. Set only when it is exceeded. */
  deltaEtaMinutes?: number;
}

export interface NegotiationSuggestion {
  /** The relaxed constraints, joined with "+", e.g. "maxEtaMinutes+maxTotal". */
  relaxed: string;
  explanation: string;
  /** True whenever the budget would be exceeded. */
  requiresUserPermission: boolean;
  items: NegotiatedItem[];
}

export interface NegotiationResult {
  exactMatchCount: number;
  /** Empty when there is a match, or when diet, allergens and closures rule everything out. */
  conflictingConstraints: RelaxableConstraint[];
  suggestions: NegotiationSuggestion[];
  neverRelaxed: typeof NEVER_RELAXED;
}

const ITEMS_PER_SUGGESTION = 3;

const isAllowed = ({ dish, restaurant }: NegotiationCandidate, policy: FoodPolicy): boolean =>
  restaurant.isOpen === true && getDishCompatibility(dish, policy).compatible;

function unmetConstraints(
  { dish, restaurant }: NegotiationCandidate,
  { cuisine, maxEtaMinutes, maxTotal, query }: NegotiationConstraints,
): RelaxableConstraint[] {
  const met: Record<RelaxableConstraint, boolean> = {
    cuisine: !cuisine || matchesQuery(restaurant.cuisine, cuisine),
    // Written as "within the limit" so that NaN counts as unmet.
    maxEtaMinutes: maxEtaMinutes == null || dish.etaMinutes <= maxEtaMinutes,
    maxTotal: maxTotal == null || dish.price <= maxTotal,
    query: !query || matchesQuery(`${dish.name} ${restaurant.name} ${restaurant.cuisine}`, query),
  };
  return RELAXABLE.filter((constraint) => !met[constraint]);
}

function toItem(
  { dish, restaurant }: NegotiationCandidate,
  relaxed: readonly RelaxableConstraint[],
  { maxTotal, maxEtaMinutes }: NegotiationConstraints,
): NegotiatedItem {
  return {
    dishId: dish.dishId,
    name: dish.name,
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    price: dish.price,
    etaMinutes: dish.etaMinutes,
    ...(relaxed.includes('maxTotal') ? { deltaPrice: dish.price - maxTotal! } : {}),
    ...(relaxed.includes('maxEtaMinutes')
      ? { deltaEtaMinutes: dish.etaMinutes - maxEtaMinutes! }
      : {}),
  };
}

function explain(relaxed: readonly RelaxableConstraint[], c: NegotiationConstraints): string {
  const changes: Record<RelaxableConstraint, string> = {
    cuisine: `looking beyond ${c.cuisine} cuisine`,
    maxEtaMinutes: `waiting longer than ${c.maxEtaMinutes} minutes`,
    maxTotal: `going over your ₹${c.maxTotal} budget (only with your permission)`,
    query: `choosing something other than "${c.query}"`,
  };
  const diet = c.diet === 'nonveg' ? '' : ` that fit your ${c.diet} diet`;
  return `Open restaurants have dishes${diet} if you are fine with ${relaxed
    .map((constraint) => changes[constraint])
    .join(' and ')}.`;
}

/**
 * Finds what stands between the user and a match, and the nearest dishes past it.
 * Diet, allergens and closed restaurants are filtered out first, so nothing can relax them.
 */
export function negotiateConstraints({
  candidates,
  constraints,
}: NegotiateInput): NegotiationResult {
  const groups = new Map<string, { relaxed: RelaxableConstraint[]; members: NegotiationCandidate[] }>();
  for (const candidate of candidates) {
    if (!isAllowed(candidate, constraints)) continue;
    const relaxed = unmetConstraints(candidate, constraints);
    const key = relaxed.join('+');
    const group = groups.get(key);
    if (group) group.members.push(candidate);
    else groups.set(key, { relaxed, members: [candidate] });
  }

  const exactMatchCount = groups.get('')?.members.length ?? 0;
  if (exactMatchCount > 0) {
    return {
      exactMatchCount,
      conflictingConstraints: [],
      suggestions: [],
      neverRelaxed: NEVER_RELAXED,
    };
  }

  // Offer a different dish only when what was asked for cannot be had at all.
  const all = [...groups.values()];
  const asked = all.filter(({ relaxed }) => !relaxed.includes('query'));
  const pool = asked.length ? asked : all;
  // Never give up more than needed: drop a group when another relaxes only part of the same list.
  const minimal = pool
    .filter(
      (group) =>
        !pool.some(
          (other) => other !== group && other.relaxed.every((c) => group.relaxed.includes(c)),
        ),
    )
    .sort(
      (a, b) =>
        Number(a.relaxed.includes('maxTotal')) - Number(b.relaxed.includes('maxTotal')) ||
        a.relaxed.length - b.relaxed.length ||
        a.relaxed.join().localeCompare(b.relaxed.join()),
    );

  /** How far past the limits a dish is, as a share of each limit. */
  const overshoot = (item: NegotiatedItem): number =>
    (item.deltaPrice ?? 0) / Math.max(1, constraints.maxTotal ?? 1) +
    (item.deltaEtaMinutes ?? 0) / Math.max(1, constraints.maxEtaMinutes ?? 1);

  return {
    exactMatchCount: 0,
    conflictingConstraints: RELAXABLE.filter((c) =>
      minimal.some(({ relaxed }) => relaxed.includes(c)),
    ),
    suggestions: minimal.map(({ relaxed, members }) => ({
      relaxed: relaxed.join('+'),
      explanation: explain(relaxed, constraints),
      requiresUserPermission: relaxed.includes('maxTotal'),
      items: members
        // Checked again on the way out, so a change to the grouping cannot leak an unsafe dish.
        .filter((candidate) => isAllowed(candidate, constraints))
        .map((candidate) => toItem(candidate, relaxed, constraints))
        .sort(
          (a, b) =>
            overshoot(a) - overshoot(b) ||
            a.price - b.price ||
            a.etaMinutes - b.etaMinutes ||
            a.dishId.localeCompare(b.dishId),
        )
        .slice(0, ITEMS_PER_SUGGESTION),
    })),
    neverRelaxed: NEVER_RELAXED,
  };
}

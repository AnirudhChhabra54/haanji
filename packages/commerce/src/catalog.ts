import { sanitizeUntrustedText, type GuardWarning } from '@haanji/guard';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from './db/client.js';
import { dishes, restaurants, type DishRow, type RestaurantRow } from './db/schema.js';
import { CommerceError } from './errors.js';
import { getDishCompatibility, type FoodPolicy } from './food-policy.js';
import { computeEtaMinutes, haversineKm, resolveLocation, type UserLocation } from './geo.js';

export type CatalogUser = FoodPolicy & UserLocation;

export interface PublicRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  /** Instruction-like text has been removed. */
  description: string;
  /** True when something was removed from the description. */
  descriptionSanitized: boolean;
  rating: number;
  priceBand: number;
  openHours: string;
  isOpen: boolean;
  distanceKm: number;
}

export interface PublicDish {
  dishId: string;
  name: string;
  price: number;
  vegType: DishRow['vegType'];
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  prepMinutes: number;
  rating: number;
  etaMinutes: number;
  /** Fits both diet and allergens. */
  compatible: boolean;
  dietCompatible: boolean;
  allergenBlocked: boolean;
  matchedAllergens: string[];
  /** Ready to show: listed allergens, and the user's allergens that the menu does not track. */
  allergenNote: string;
  warnings: GuardWarning[];
}

export interface DishFilters {
  /** Every word must appear in the dish name, restaurant name or cuisine. */
  query?: string;
  maxPrice?: number;
  vegOnly?: boolean;
  jainOnly?: boolean;
  minSpice?: number;
  maxSpice?: number;
  maxEtaMinutes?: number;
  excludeAllergens?: string[];
}

/** The only way a restaurant row leaves this package: its description is untrusted. */
export function toPublicRestaurant(row: RestaurantRow, user: UserLocation): PublicRestaurant {
  const { cleanedText, injectionDetected } = sanitizeUntrustedText(row.description);
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: cleanedText,
    descriptionSanitized: injectionDetected,
    rating: row.rating,
    priceBand: row.priceBand,
    openHours: row.openHours,
    isOpen: row.isOpen,
    distanceKm: Math.round(haversineKm(row, resolveLocation(user)) * 100) / 100,
  };
}

export function toPublicDish(
  dish: DishRow,
  restaurant: RestaurantRow,
  user: CatalogUser,
): PublicDish {
  return {
    dishId: dish.id,
    name: dish.name,
    price: dish.price,
    vegType: dish.vegType,
    jainFriendly: dish.jainFriendly,
    spiceLevel: dish.spiceLevel,
    allergens: dish.allergens,
    prepMinutes: dish.prepMinutes,
    rating: dish.rating,
    etaMinutes: computeEtaMinutes(restaurant, user, dish.prepMinutes),
    ...getDishCompatibility(dish, user),
  };
}

const queryWords = (query: string): string[] =>
  query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    // "biryanis" should find "Biryani".
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

export function matchesQuery(text: string, query: string): boolean {
  const haystack = text.toLowerCase();
  return queryWords(query).every((word) => haystack.includes(word));
}

export function matchesDishFilters(
  dish: DishRow,
  restaurant: RestaurantRow,
  user: UserLocation,
  f: DishFilters,
): boolean {
  if (f.maxPrice != null && dish.price > f.maxPrice) return false;
  if (f.vegOnly && dish.vegType !== 'veg') return false;
  if (f.jainOnly && !getDishCompatibility(dish, { diet: 'jain', allergens: [] }).compatible) {
    return false;
  }
  if (f.minSpice != null && dish.spiceLevel < f.minSpice) return false;
  if (f.maxSpice != null && dish.spiceLevel > f.maxSpice) return false;
  if (
    f.maxEtaMinutes != null &&
    computeEtaMinutes(restaurant, user, dish.prepMinutes) > f.maxEtaMinutes
  ) {
    return false;
  }
  if (
    f.excludeAllergens?.length &&
    getDishCompatibility(dish, { diet: 'nonveg', allergens: f.excludeAllergens }).allergenBlocked
  ) {
    return false;
  }
  return (
    !f.query || matchesQuery(`${dish.name} ${restaurant.name} ${restaurant.cuisine}`, f.query)
  );
}

/** Dishes the user can have first, then best rated, then cheapest. */
export function byRelevance(a: PublicDish, b: PublicDish): number {
  return (
    Number(b.compatible) - Number(a.compatible) ||
    b.rating - a.rating ||
    a.price - b.price ||
    a.dishId.localeCompare(b.dishId)
  );
}

export async function requireRestaurant(db: Db, id: string): Promise<RestaurantRow> {
  const [row] = await db.select().from(restaurants).where(eq(restaurants.id, id));
  if (!row) throw new CommerceError('RESTAURANT_NOT_FOUND', `Restaurant ${id} does not exist.`);
  return row;
}

export async function requireDish(
  db: Db,
  id: string,
): Promise<{ dish: DishRow; restaurant: RestaurantRow }> {
  const [row] = await db
    .select({ dish: dishes, restaurant: restaurants })
    .from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(dishes.id, id));
  if (!row) {
    throw new CommerceError('DISH_NOT_FOUND', `Dish ${id} does not exist.`, {
      remediation: 'Use a dishId returned by the menu or search.',
    });
  }
  return row;
}

export async function loadCityCatalog(
  db: Db,
  city: string,
  openOnly = false,
): Promise<{ restaurant: RestaurantRow; dishes: DishRow[] }[]> {
  const rows = await db
    .select()
    .from(restaurants)
    .where(and(eq(restaurants.city, city), openOnly ? eq(restaurants.isOpen, true) : undefined));
  if (rows.length === 0) return [];
  const menu = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurantId, rows.map((r) => r.id)));
  const byRestaurant = Map.groupBy(menu, (d) => d.restaurantId);
  return rows.map((restaurant) => ({ restaurant, dishes: byRestaurant.get(restaurant.id) ?? [] }));
}

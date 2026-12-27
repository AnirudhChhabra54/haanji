import { DIETS, type Diet } from './db/schema.js';
import { invalid } from './errors.js';
import { cleanAllergens } from './food-policy.js';
import { CITIES, parseCity, type City } from './geo.js';

const MAX_INT = 2_147_483_647;
export const MAX_QUANTITY = 100;

export function requireDiet(value: unknown): Diet {
  if (!DIETS.includes(value as Diet)) throw invalid(`diet must be one of: ${DIETS.join(', ')}.`);
  return value as Diet;
}

export function requireCity(value: unknown): City {
  const city = parseCity(value);
  if (!city) throw invalid(`city must be one of: ${CITIES.join(', ')}.`);
  return city;
}

export function requireAllergens(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 50) {
    throw invalid('allergens must be a list of up to 50 names.');
  }
  if (!value.every((v): v is string => typeof v === 'string' && v.length <= 60)) {
    throw invalid('Each allergen must be text of at most 60 characters.');
  }
  return cleanAllergens(value);
}

/** For a stored limit: `undefined` leaves it as it is, `null` removes it. */
export const amountChange = (value: unknown, field: string): number | null | undefined =>
  value === undefined ? undefined : optionalAmount(value, field);

/** Whole rupees. Prices are integers, so rounding a cap down never changes what fits under it. */
export function optionalAmount(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw invalid(`${field} must be a non-negative number.`);
  }
  return Math.min(Math.floor(value), MAX_INT);
}

export function requireQuantity(value: unknown, min: 0 | 1): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > MAX_QUANTITY) {
    throw invalid(`quantity must be a whole number from ${min} to ${MAX_QUANTITY}.`);
  }
  return value as number;
}

export function requireText(value: unknown, field: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw invalid(`${field} must be 1 to ${max} characters.`);
  return text;
}

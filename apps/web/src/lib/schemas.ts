import { DIETS, WEATHERS } from '@haanji/commerce';
import { z } from 'zod';

/**
 * Shapes only. Request bodies are strict, so that a misspelt `maxTotal` is an error and not a limit
 * that is silently dropped. `/api/eval/token` and `/api/chat` ignore extra fields on purpose.
 * City names, quantities and lengths are checked again by @haanji/commerce.
 */
export const diet = z.enum(DIETS);
export const allergens = z.array(z.string().max(60)).max(50);
export const amount = z.number().finite().nonnegative();
export const weather = z.enum(WEATHERS);
export const quantity = z.number().int();
export const id = z.string().trim().min(1).max(100);

export const profile = z.strictObject({
  name: z.string().max(100).optional(),
  city: z.string().max(60).optional(),
  address: z.string().max(300).optional(),
  diet: diet.optional(),
  allergens: allergens.optional(),
  defaultBudget: amount.nullable().optional(),
});

const flag = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')
  .optional();
const text = z.string().trim().max(200).optional();
const numeric = z.coerce.number().finite().nonnegative().optional();

/** Query string of the catalogue endpoints. */
export const dishQuery = {
  query: text,
  maxPrice: numeric,
  minSpice: numeric,
  maxSpice: numeric,
  vegOnly: flag,
  jainOnly: flag,
};
export const restaurantQuery = z.object({
  ...dishQuery,
  city: text,
  cuisine: text,
  maxEtaMinutes: numeric,
  openOnly: flag,
});
export const menuQuery = z.object({ ...dishQuery, compatibleOnly: flag });

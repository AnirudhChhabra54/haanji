import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import {
  CommerceError,
  createCommerceService,
  dishes,
  restaurants,
  type CommerceService,
  type Diet,
  type DishRow,
  type ProfileInput,
  type User,
} from '../index.js';

export const START = Date.UTC(2026, 0, 15, 7, 0, 0);

export interface Harness {
  service: CommerceService;
  clock: { advance(seconds: number): void };
  newUser(profile?: ProfileInput): Promise<User>;
  dish(id: string): Promise<DishRow>;
  menu(restaurantId: string): Promise<DishRow[]>;
}

/** A real in-memory database with the full dataset and a controllable clock. */
export async function createHarness(): Promise<Harness> {
  let now = START;
  let n = 0;
  const service = await createCommerceService({ mode: 'memory', now: () => now });
  return {
    service,
    clock: { advance: (seconds) => void (now += seconds * 1000) },
    async newUser(profile = {}) {
      const { user } = await service.auth.signup({
        email: `user${++n}@example.com`,
        password: 'correct horse',
        diet: 'nonveg' as Diet,
        city: 'Bengaluru',
        address: '12 MG Road',
        ...profile,
      });
      return user;
    },
    async dish(id) {
      const [row] = await service.db.select().from(dishes).where(eq(dishes.id, id));
      return row!;
    },
    menu: (restaurantId) =>
      service.db
        .select()
        .from(dishes)
        .where(eq(dishes.restaurantId, restaurantId))
        .orderBy(dishes.id),
  };
}

export async function setOpen(h: Harness, restaurantId: string, isOpen: boolean): Promise<void> {
  await h.service.db.update(restaurants).set({ isOpen }).where(eq(restaurants.id, restaurantId));
}

export async function setPrice(h: Harness, dishId: string, price: number): Promise<void> {
  await h.service.db.update(dishes).set({ price }).where(eq(dishes.id, dishId));
}

/** Assert that a call is refused with `code`, and return the error. */
export async function refusal(call: Promise<unknown>, code: string): Promise<CommerceError> {
  const error = await call.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CommerceError);
  expect((error as CommerceError).code).toBe(code);
  return error as CommerceError;
}

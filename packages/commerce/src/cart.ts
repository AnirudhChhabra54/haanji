import type { GuardCartLine, GuardCartSnapshot, GuardUserPolicy, GuardWarning } from '@haanji/guard';
import { asc, eq } from 'drizzle-orm';
import type { User } from './auth.js';
import type { Db } from './db/client.js';
import {
  cartItems,
  carts,
  dishes,
  groupCartItems,
  groupParticipants,
  groupSessions,
  restaurants,
  users,
  type DishRow,
  type RestaurantRow,
} from './db/schema.js';
import { toUser } from './auth.js';
import { CommerceError } from './errors.js';
import { cleanAllergens, toGuardItem, type Eater } from './food-policy.js';

/** Services reload the user, so callers only need the authenticated id. */
export type UserRef = Pick<User, 'id'>;

export interface CartLine {
  dish: DishRow;
  quantity: number;
}

/** Who ordered each dish of a converted group cart. */
type GroupLines = Map<string, { quantity: number; eaters: Eater[] }>;

export interface LoadedCart {
  restaurant: RestaurantRow | null;
  maxTotal: number | null;
  /** Allergies stated for this cart. Judge its owner with `withCartAllergens`. */
  excludeAllergens: string[];
  groupCode: string | null;
  lines: CartLine[];
  group: GroupLines;
}

export async function loadUser(db: Db, { id }: UserRef): Promise<User> {
  const [row] = await db.select().from(users).where(eq(users.id, id));
  if (!row) throw new CommerceError('USER_NOT_FOUND', 'This user does not exist.');
  return toUser(row);
}

/** Load the user and hold a row lock, so one user's cart changes and orders run one at a time. */
export async function lockUser(tx: Db, { id }: UserRef): Promise<User> {
  const [row] = await tx.select().from(users).where(eq(users.id, id)).for('update');
  if (!row) throw new CommerceError('USER_NOT_FOUND', 'This user does not exist.');
  return toUser(row);
}

async function loadGroupLines(db: Db, code: string): Promise<GroupLines> {
  const rows = await db
    .select({ item: groupCartItems, person: groupParticipants })
    .from(groupCartItems)
    .innerJoin(groupParticipants, eq(groupParticipants.id, groupCartItems.participantId))
    .where(eq(groupCartItems.groupCode, code));
  const out: GroupLines = new Map();
  for (const { item, person } of rows) {
    const line = out.get(item.dishId) ?? { quantity: 0, eaters: [] };
    line.quantity += item.quantity;
    line.eaters.push({ name: person.displayName, diet: person.diet, allergens: person.allergens });
    out.set(item.dishId, line);
  }
  return out;
}

export async function loadCart(db: Db, userId: string): Promise<LoadedCart> {
  const [head] = await db
    .select({ cart: carts, restaurant: restaurants })
    .from(carts)
    .leftJoin(restaurants, eq(restaurants.id, carts.restaurantId))
    .where(eq(carts.userId, userId));
  const lines = await db
    .select({ dish: dishes, quantity: cartItems.quantity })
    .from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(cartItems.userId, userId))
    .orderBy(asc(dishes.id));
  const groupCode = head?.cart.groupCode ?? null;
  return {
    restaurant: head?.restaurant ?? null,
    maxTotal: head?.cart.maxTotal ?? null,
    excludeAllergens: head?.cart.excludeAllergens ?? [],
    groupCode,
    lines,
    group: groupCode ? await loadGroupLines(db, groupCode) : new Map(),
  };
}

/** Empty the cart. A group behind it reopens so that friends can change their picks. */
export async function resetCart(tx: Db, userId: string, now: Date): Promise<void> {
  const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId));
  await tx.delete(cartItems).where(eq(cartItems.userId, userId));
  if (!cart) return;
  await tx
    .update(carts)
    .set({
      restaurantId: null,
      maxTotal: null,
      excludeAllergens: [],
      groupCode: null,
      updatedAt: now,
    })
    .where(eq(carts.userId, userId));
  if (cart.groupCode) {
    await tx
      .update(groupSessions)
      .set({ status: 'open' })
      .where(eq(groupSessions.code, cart.groupCode));
  }
}

/** The user with the allergies stated for this cart added. They can only make the rules stricter. */
export const withCartAllergens = (user: User, excludeAllergens: readonly string[]): User => ({
  ...user,
  allergens: cleanAllergens([...user.allergens, ...excludeAllergens]),
});

export const sumLines = (lines: CartLine[]): number =>
  lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);

export const maxPrep = (lines: CartLine[]): number =>
  Math.max(...lines.map((l) => l.dish.prepMinutes));

export function toPolicy(user: User): GuardUserPolicy {
  return {
    userId: user.id,
    defaultBudget: user.defaultBudget,
    attributes: { diet: user.diet, allergens: user.allergens },
  };
}

/** Group dishes are judged for the friends who chose them; any extra portions are the host's. */
export function toGuardLine(line: CartLine, user: User, group: GroupLines): GuardCartLine {
  const ordered = group.get(line.dish.id);
  const eaters = ordered && [...ordered.eaters];
  if (eaters && line.quantity > ordered.quantity) {
    eaters.push({ name: user.name, diet: user.diet, allergens: user.allergens });
  }
  return { item: toGuardItem(line.dish, eaters), quantity: line.quantity };
}

export function toSnapshot(
  user: User,
  restaurant: RestaurantRow | null,
  lines: CartLine[],
  maxTotal: number | null,
  group: GroupLines = new Map(),
): GuardCartSnapshot {
  return {
    userId: user.id,
    merchantId: restaurant?.id ?? '',
    lines: lines.map((line) => toGuardLine(line, user, group)),
    total: sumLines(lines),
    deliveryAddress: user.address,
    maxTotal,
    metadata: { isOpen: restaurant?.isOpen, restaurantName: restaurant?.name },
  };
}

export function cityWarnings(user: User, restaurant: RestaurantRow): GuardWarning[] {
  if (user.city === restaurant.city) return [];
  return [
    {
      code: 'DIFFERENT_CITY',
      message: `${restaurant.name} is in ${restaurant.city}, but the delivery address is in ${user.city}. The ETA reflects that distance.`,
    },
  ];
}

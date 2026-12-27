import { randomBytes, randomUUID } from 'node:crypto';
import {
  DEFAULT_CONFIRMATION_TTL_MS,
  computeCartStateHash,
  createGuardEngine,
  isHighValue,
  verifyConfirmationToken,
  type GuardDecision,
  type GuardViolation,
  type GuardWarning,
} from '@haanji/guard';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { createAuthService, type User } from './auth.js';
import {
  cityWarnings,
  loadCart,
  loadUser,
  lockUser,
  maxPrep,
  resetCart,
  sumLines,
  toGuardLine,
  toPolicy,
  toSnapshot,
  withCartAllergens,
  type CartLine,
  type LoadedCart,
  type UserRef,
} from './cart.js';
import {
  byRelevance,
  loadCityCatalog,
  matchesDishFilters,
  requireDish,
  requireRestaurant,
  toPublicDish,
  toPublicRestaurant,
  type DishFilters,
  type PublicDish,
  type PublicRestaurant,
} from './catalog.js';
import { createChatService } from './chats.js';
import { DbConfirmationStore } from './confirmation-store.js';
import { createDb, type Db, type DbOptions } from './db/client.js';
import {
  cartItems,
  carts,
  dishes,
  groupSessions,
  orderItems,
  orders,
  restaurants,
  type OrderItemRow,
  type OrderRow,
  type RestaurantRow,
} from './db/schema.js';
import { CommerceError, fromDecision } from './errors.js';
import { foodRules, getDishCompatibility } from './food-policy.js';
import { computeEtaMinutes } from './geo.js';
import { createGroupService } from './groups.js';
import { CANCEL_WINDOW_MS, computeOrderStatus, type OrderStatusView } from './order-status.js';
import { createRateLimitService } from './rate-limits.js';
import { ensureSeeded } from './seed.js';
import { createSuggestionService } from './suggestions.js';
import {
  MAX_QUANTITY,
  amountChange,
  requireAllergens,
  requireCity,
  requireQuantity,
} from './validation.js';

export interface RestaurantFilters extends DishFilters {
  /** Defaults to the user's city. */
  city?: string;
  cuisine?: string;
  minRating?: number;
  priceBand?: number;
  openOnly?: boolean;
}

export interface MenuFilters extends DishFilters {
  /** Hide dishes the user cannot have. By default they are listed and marked. */
  compatibleOnly?: boolean;
}

export interface RestaurantResult extends PublicRestaurant {
  /** For the quickest matching dish the user can have, or any matching dish if there is none. */
  etaMinutes: number;
  /** Best matching dishes that fit the user's diet and allergens. */
  topDishes: PublicDish[];
  compatibleDishCount: number;
  /** Matching dishes ruled out by the user's diet or allergens. */
  blockedDishCount: number;
}

export interface Menu {
  restaurant: PublicRestaurant & { etaMinutes: number };
  dishes: PublicDish[];
}

export interface CartItemView {
  dishId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  prepMinutes: number;
  allergens: string[];
  /** Ready to show: listed allergens, and the user's allergens that the menu does not track. */
  allergenNote: string;
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
}

export interface CartView {
  restaurant: PublicRestaurant | null;
  items: CartItemView[];
  subtotal: number;
  /** Equal to `subtotal`: there are no fees. */
  total: number;
  etaMinutes: number | null;
  maxTotal: number | null;
  /** Allergies stated for this cart, on top of the profile's. */
  excludeAllergens: string[];
  deliveryAddress: string;
  groupCode: string | null;
  warnings: GuardWarning[];
  /** Problems that will stop a preview, such as a restaurant that has since closed. */
  blockers: GuardViolation[];
}

export interface OrderPreview {
  status: 'ready';
  confirmationId: string;
  expiresAt: string;
  /** Placing this order will ask for a second confirmation. */
  requiresHighValueReconfirm: boolean;
  cart: CartView;
  warnings: GuardWarning[];
  message: string;
  nextStep: string;
}

export interface OrderView extends OrderStatusView {
  orderId: string;
  restaurant: { id: string; name: string };
  items: { dishId: string; name: string; unitPrice: number; quantity: number; lineTotal: number }[];
  total: number;
  deliveryAddress: string;
  etaMinutes: number;
  placedAt: string;
  cancelledAt: string | null;
  groupCode: string | null;
}

export type PlaceOrderResult =
  | {
      status: 'second_confirmation_required';
      /** New single-use id. The one just sent is spent. */
      confirmationId: string;
      expiresAt: string;
      total: number;
      cart: CartView;
      warnings: GuardWarning[];
      message: string;
      nextStep: string;
    }
  | { status: 'placed'; order: OrderView; warnings: GuardWarning[]; message: string };

export interface UsualDish {
  dish: PublicDish;
  /** Number of past orders that included it. */
  timesOrdered: number;
  lastQuantity: number;
  lastUnitPrice: number;
  priceChanged: boolean;
  /** Orderable now: restaurant open, and the dish fits the current diet and allergens. */
  available: boolean;
  notes: string[];
}

export interface UsualOrder {
  restaurant: PublicRestaurant;
  orderCount: number;
  lastOrderedAt: string;
  dishes: UsualDish[];
  /** Total of the available dishes at their last quantities and current prices. */
  currentTotal: number;
  /** Every dish is available. */
  reorderable: boolean;
}

export interface CommerceServiceOptions extends DbOptions {
  /** Use an existing database instead of opening one. The caller then closes it. */
  db?: Db;
  /** Clock in epoch milliseconds. */
  now?: () => number;
}

const rupees = (n: number): string => `₹${n.toLocaleString('en-IN')}`;

function toItemView({ dish, quantity }: CartLine, user: User, group: LoadedCart['group']): CartItemView {
  // A group dish is described for whoever ordered it.
  const allergens = group.get(dish.id)?.eaters.flatMap((e) => e.allergens) ?? user.allergens;
  return {
    dishId: dish.id,
    name: dish.name,
    unitPrice: dish.price,
    quantity,
    lineTotal: dish.price * quantity,
    prepMinutes: dish.prepMinutes,
    allergens: dish.allergens,
    allergenNote: getDishCompatibility(dish, { diet: user.diet, allergens }).allergenNote,
    vegType: dish.vegType,
    jainFriendly: dish.jainFriendly,
    spiceLevel: dish.spiceLevel,
  };
}

function toOrderView(
  order: OrderRow,
  restaurant: { id: string; name: string },
  items: OrderItemRow[],
  now: number,
): OrderView {
  return {
    orderId: order.id,
    restaurant: { id: restaurant.id, name: restaurant.name },
    items: items.map((i) => ({
      dishId: i.dishId,
      name: i.dishName,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      lineTotal: i.unitPrice * i.quantity,
    })),
    total: order.total,
    deliveryAddress: order.deliveryAddress,
    etaMinutes: order.etaMinutes,
    placedAt: order.placedAt.toISOString(),
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    groupCode: order.groupCode,
    ...computeOrderStatus(order, now),
  };
}

/** The cart, restaurant and address in one line, for the user to confirm. */
function describe(user: User, cart: CartView): string {
  const items = cart.items.map((i) => `${i.quantity} × ${i.name}`).join(', ');
  return `${items} from ${cart.restaurant!.name} to ${user.address}. Total ${rupees(cart.total)}, about ${cart.etaMinutes} minutes.`;
}

/** Build the service on an open, seeded database. */
export function buildCommerceService(db: Db, now: () => number = Date.now) {
  /** Bound to one transaction and one instant. */
  function guardFor(tx: Db, at: number) {
    const store = new DbConfirmationStore(tx, () => at);
    const engine = createGuardEngine({
      rules: foodRules,
      store,
      now: () => at,
      confirmationTtlMs: DEFAULT_CONFIRMATION_TTL_MS,
    });
    return { store, engine };
  }
  const confirmationExpiry = (at: number) =>
    new Date(at + DEFAULT_CONFIRMATION_TTL_MS).toISOString();

  async function describeCart(tx: Db, owner: User, cart: LoadedCart): Promise<CartView> {
    const user = withCartAllergens(owner, cart.excludeAllergens);
    const { restaurant, lines, maxTotal, groupCode, group } = cart;
    const total = sumLines(lines);
    const view: CartView = {
      restaurant: restaurant && toPublicRestaurant(restaurant, user),
      items: lines.map((line) => toItemView(line, user, group)),
      subtotal: total,
      total,
      etaMinutes: null,
      maxTotal,
      excludeAllergens: cart.excludeAllergens,
      deliveryAddress: user.address,
      groupCode,
      warnings: [],
      blockers: [],
    };
    if (!restaurant || lines.length === 0) return view;
    // Without a candidate the rules judge every line, and nothing is issued or stored.
    const { warnings, violations } = await guardFor(tx, now()).engine.evaluateAdd({
      user: toPolicy(user),
      cart: toSnapshot(user, restaurant, lines, maxTotal, group),
    });
    return {
      ...view,
      etaMinutes: computeEtaMinutes(restaurant, user, maxPrep(lines)),
      warnings: [...cityWarnings(user, restaurant), ...warnings],
      blockers: violations,
    };
  }

  const viewIn = async (tx: Db, user: User) => describeCart(tx, user, await loadCart(tx, user.id));

  /** Dishes from the same restaurant that fit the user and the remaining budget. */
  async function cheaperAlternatives(
    tx: Db,
    user: User,
    restaurant: RestaurantRow,
    maxPrice: number,
  ): Promise<PublicDish[]> {
    const menu = await tx.select().from(dishes).where(eq(dishes.restaurantId, restaurant.id));
    return menu
      .filter((d) => d.price <= maxPrice)
      .map((d) => toPublicDish(d, restaurant, user))
      .filter((d) => d.compatible)
      .sort(byRelevance)
      .slice(0, 3);
  }

  async function refuse(
    tx: Db,
    decision: GuardDecision,
    user: User,
    restaurant: RestaurantRow | null,
    maxPrice: number,
  ): Promise<CommerceError> {
    const overCap = decision.code === 'EXCEEDS_MAX_TOTAL' && restaurant;
    return fromDecision(
      decision,
      overCap
        ? { alternatives: await cheaperAlternatives(tx, user, restaurant, maxPrice) }
        : undefined,
    );
  }

  async function saveLine(tx: Db, userId: string, dishId: string, quantity: number) {
    await tx
      .insert(cartItems)
      .values({ userId, dishId, quantity })
      .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity } });
  }

  async function loadOrders(tx: Db, userId: string, orderId?: string): Promise<OrderView[]> {
    const rows = await tx
      .select({ order: orders, restaurant: { id: restaurants.id, name: restaurants.name } })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(and(eq(orders.userId, userId), orderId ? eq(orders.id, orderId) : undefined))
      .orderBy(desc(orders.placedAt), desc(orders.id));
    if (rows.length === 0) return [];
    const items = await tx
      .select()
      .from(orderItems)
      .where(inArray(orderItems.orderId, rows.map((r) => r.order.id)))
      .orderBy(orderItems.dishId);
    const byOrder = Map.groupBy(items, (i) => i.orderId);
    return rows.map((r) =>
      toOrderView(r.order, r.restaurant, byOrder.get(r.order.id) ?? [], now()),
    );
  }

  /** Another user's order looks exactly like one that does not exist. */
  async function requireOrder(tx: Db, userId: string, orderId: string): Promise<OrderView> {
    const [order] = await loadOrders(tx, userId, orderId);
    if (!order) throw new CommerceError('ORDER_NOT_FOUND', `Order ${orderId} was not found.`);
    return order;
  }

  return {
    async searchRestaurants(
      ref: UserRef,
      filters: RestaurantFilters = {},
    ): Promise<RestaurantResult[]> {
      const user = await loadUser(db, ref);
      const city = filters.city === undefined ? user.city : requireCity(filters.city);
      const results: RestaurantResult[] = [];
      for (const { restaurant, dishes: menu } of await loadCityCatalog(db, city, filters.openOnly)) {
        const { cuisine, minRating, priceBand } = filters;
        if (cuisine && restaurant.cuisine.toLowerCase() !== cuisine.trim().toLowerCase()) continue;
        if (minRating != null && restaurant.rating < minRating) continue;
        if (priceBand != null && restaurant.priceBand !== priceBand) continue;
        const matches = menu
          .filter((d) => matchesDishFilters(d, restaurant, user, filters))
          .map((d) => toPublicDish(d, restaurant, user))
          .sort(byRelevance);
        if (matches.length === 0) continue;
        const compatible = matches.filter((d) => d.compatible);
        results.push({
          ...toPublicRestaurant(restaurant, user),
          etaMinutes: Math.min(
            ...(compatible.length ? compatible : matches).map((d) => d.etaMinutes),
          ),
          topDishes: compatible.slice(0, 3),
          compatibleDishCount: compatible.length,
          blockedDishCount: matches.length - compatible.length,
        });
      }
      return results.sort(
        (a, b) =>
          Number(b.isOpen) - Number(a.isOpen) ||
          Number(b.compatibleDishCount > 0) - Number(a.compatibleDishCount > 0) ||
          b.rating - a.rating ||
          a.etaMinutes - b.etaMinutes ||
          a.id.localeCompare(b.id),
      );
    },

    async getMenu(ref: UserRef, restaurantId: string, filters: MenuFilters = {}): Promise<Menu> {
      const user = await loadUser(db, ref);
      const restaurant = await requireRestaurant(db, restaurantId);
      const menu = await db.select().from(dishes).where(eq(dishes.restaurantId, restaurantId));
      const quickest = Math.min(...menu.map((d) => d.prepMinutes));
      return {
        restaurant: {
          ...toPublicRestaurant(restaurant, user),
          etaMinutes: computeEtaMinutes(restaurant, user, quickest),
        },
        dishes: menu
          .filter((d) => matchesDishFilters(d, restaurant, user, filters))
          .map((d) => toPublicDish(d, restaurant, user))
          .filter((d) => d.compatible || !filters.compatibleOnly)
          .sort(byRelevance),
      };
    },

    /**
     * Adds to any quantity already in the cart. A refused add changes nothing.
     * `maxTotal`: omit to keep the cart's cap, `null` to remove it. `excludeAllergens` adds to the
     * allergies already stated for this cart; nothing but emptying the cart removes them.
     */
    async addToCart(
      ref: UserRef,
      input: {
        dishId: string;
        quantity?: number;
        maxTotal?: number | null;
        excludeAllergens?: string[];
      },
    ): Promise<CartView> {
      const added = requireQuantity(input.quantity ?? 1, 1);
      const statedCap = amountChange(input.maxTotal, 'maxTotal');
      return db.transaction(async (tx) => {
        const owner = await lockUser(tx, ref);
        const { dish, restaurant } = await requireDish(tx, input.dishId);
        const cart = await loadCart(tx, owner.id);
        const excludeAllergens = requireAllergens([
          ...cart.excludeAllergens,
          ...(input.excludeAllergens ?? []),
        ]);
        const user = withCartAllergens(owner, excludeAllergens);
        const conflict = cart.lines.length > 0 && cart.restaurant?.id !== restaurant.id;

        // On a conflict, judge the dish alone first: nobody should clear a cart for a dish
        // that would then be refused.
        const others = conflict ? [] : cart.lines.filter((l) => l.dish.id !== dish.id);
        const existing = conflict ? undefined : cart.lines.find((l) => l.dish.id === dish.id);
        const line = {
          dish,
          quantity: requireQuantity((existing?.quantity ?? 0) + added, 1),
        };
        const maxTotal =
          statedCap !== undefined ? statedCap : conflict ? null : cart.maxTotal;
        const lines = [...others, line];
        const { engine, store } = guardFor(tx, now());
        const decision = await engine.evaluateAdd({
          user: toPolicy(user),
          cart: toSnapshot(user, restaurant, lines, maxTotal, cart.group),
          candidate: toGuardLine(line, user, cart.group),
        });
        if (!decision.allowed) {
          const spent = sumLines(lines) - dish.price * added;
          throw await refuse(tx, decision, user, restaurant, ((maxTotal ?? 0) - spent) / added);
        }
        if (conflict) {
          throw new CommerceError(
            'CART_RESTAURANT_CONFLICT',
            `The cart has items from ${cart.restaurant?.name}. A cart can hold one restaurant at a time.`,
            {
              remediation:
                'Ask the user. If they want to switch, call clear_cart first, then add this dish.',
              details: {
                currentRestaurantId: cart.restaurant?.id,
                requestedRestaurantId: restaurant.id,
              },
            },
          );
        }

        const head = {
          restaurantId: restaurant.id,
          maxTotal,
          excludeAllergens,
          updatedAt: new Date(now()),
        };
        await tx
          .insert(carts)
          .values({ userId: user.id, ...head })
          .onConflictDoUpdate({ target: carts.userId, set: head });
        await saveLine(tx, user.id, dish.id, line.quantity);
        await store.invalidateForUser(user.id);
        return viewIn(tx, user);
      });
    },

    /** Sets the quantity; 0 removes the dish. */
    async updateCartItem(
      ref: UserRef,
      input: { dishId: string; quantity: number },
    ): Promise<CartView> {
      const quantity = requireQuantity(input.quantity, 0);
      return db.transaction(async (tx) => {
        const owner = await lockUser(tx, ref);
        const cart = await loadCart(tx, owner.id);
        const user = withCartAllergens(owner, cart.excludeAllergens);
        const current = cart.lines.find((l) => l.dish.id === input.dishId);
        if (!current) {
          throw new CommerceError('ITEM_NOT_IN_CART', `Dish ${input.dishId} is not in the cart.`, {
            remediation: 'View the cart for its dishIds, or add the dish.',
          });
        }
        const { engine, store } = guardFor(tx, now());
        const others = cart.lines.filter((l) => l !== current);
        if (quantity === 0 && others.length === 0) {
          await resetCart(tx, user.id, new Date(now()));
        } else if (quantity === 0) {
          await tx
            .delete(cartItems)
            .where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, input.dishId)));
        } else {
          const line = { dish: current.dish, quantity };
          const lines = [...others, line];
          const decision = await engine.evaluateAdd({
            user: toPolicy(user),
            cart: toSnapshot(user, cart.restaurant, lines, cart.maxTotal, cart.group),
            candidate: toGuardLine(line, user, cart.group),
          });
          // A cart over its cap can be reduced in steps; preview and place still enforce the cap.
          const stepDown =
            quantity < current.quantity &&
            decision.violations.every((v) => v.code === 'EXCEEDS_MAX_TOTAL');
          if (!decision.allowed && !stepDown) {
            const room = ((cart.maxTotal ?? 0) - sumLines(others)) / quantity;
            throw await refuse(tx, decision, user, cart.restaurant, room);
          }
          await saveLine(tx, user.id, input.dishId, quantity);
        }
        await store.invalidateForUser(user.id);
        return viewIn(tx, user);
      });
    },

    async clearCart(ref: UserRef): Promise<CartView> {
      return db.transaction(async (tx) => {
        const user = await lockUser(tx, ref);
        await resetCart(tx, user.id, new Date(now()));
        await guardFor(tx, now()).store.invalidateForUser(user.id);
        return viewIn(tx, user);
      });
    },

    async viewCart(ref: UserRef): Promise<CartView> {
      return viewIn(db, await loadUser(db, ref));
    },

    /** Checks everything and issues a confirmation id. Nothing is ordered. `maxTotal` as in `addToCart`. */
    async previewOrder(
      ref: UserRef,
      input: { acknowledgeOverBudget?: boolean; maxTotal?: number | null } = {},
    ): Promise<OrderPreview> {
      const statedCap = amountChange(input.maxTotal, 'maxTotal');
      const result = await db.transaction(async (tx) => {
        const at = now();
        const owner = await lockUser(tx, ref);
        const cart = await loadCart(tx, owner.id);
        const user = withCartAllergens(owner, cart.excludeAllergens);
        // Kept even when the preview is refused, so repeating the call without it changes nothing.
        if (statedCap !== undefined && cart.lines.length > 0) {
          cart.maxTotal = statedCap;
          await tx.update(carts).set({ maxTotal: statedCap }).where(eq(carts.userId, user.id));
        }
        const decision = await guardFor(tx, at).engine.evaluatePreview({
          user: toPolicy(user),
          cart: toSnapshot(user, cart.restaurant, cart.lines, cart.maxTotal, cart.group),
          acknowledgeOverBudget: input.acknowledgeOverBudget,
        });
        if (!decision.allowed || !cart.restaurant) {
          return refuse(tx, decision, user, cart.restaurant, cart.maxTotal ?? 0);
        }
        const view = await describeCart(tx, user, cart);
        const highValue = isHighValue(view.total);
        return {
          status: 'ready' as const,
          confirmationId: decision.confirmationToken!,
          expiresAt: confirmationExpiry(at),
          requiresHighValueReconfirm: highValue,
          cart: view,
          warnings: [...cityWarnings(user, cart.restaurant), ...decision.warnings],
          message: `Please confirm: ${describe(user, view)}`,
          nextStep:
            'Show this to the user. Only after they explicitly agree, place the order with this confirmationId.' +
            (highValue ? ' They will be asked to confirm once more because of the amount.' : ''),
        };
      });
      // Thrown outside the transaction so that the stated cap is kept.
      if (result instanceof CommerceError) throw result;
      return result;
    },

    /** Delivers to the profile address; changing it requires a new preview. */
    async placeOrder(
      ref: UserRef,
      input: { confirmationId: string },
    ): Promise<PlaceOrderResult> {
      const { confirmationId } = input;
      const result = await db.transaction(async (tx): Promise<PlaceOrderResult | CommerceError> => {
        const at = now();
        const owner = await lockUser(tx, ref);
        const cart = await loadCart(tx, owner.id);
        const user = withCartAllergens(owner, cart.excludeAllergens);
        const { engine, store } = guardFor(tx, at);
        const snapshot = toSnapshot(user, cart.restaurant, cart.lines, cart.maxTotal, cart.group);

        if (cart.lines.length === 0) {
          // Placing empties the cart, so explain a replay by its token and not by the empty cart.
          const token = await verifyConfirmationToken({
            store,
            token: confirmationId,
            userId: user.id,
            cartHash: computeCartStateHash(snapshot),
            now: at,
          });
          if (!token.ok && token.code !== 'CONFIRMATION_MISSING') {
            return new CommerceError(
              token.code,
              token.code === 'CONFIRMATION_ALREADY_USED'
                ? 'This confirmation has already been used. No new order was placed.'
                : 'This confirmation is not valid, and the cart is empty.',
              { remediation: 'Check the existing orders, or add items and preview again.' },
            );
          }
        }

        const decision = await engine.evaluatePlace({
          user: toPolicy(user),
          cart: snapshot,
          confirmationToken: confirmationId,
        });
        if (decision.status === 'require_reconfirmation') {
          const view = await describeCart(tx, user, cart);
          return {
            status: 'second_confirmation_required',
            confirmationId: decision.confirmationToken!,
            expiresAt: confirmationExpiry(at),
            total: view.total,
            cart: view,
            warnings: decision.warnings,
            message: `Nothing has been ordered yet. This is a large order, so please confirm again: ${describe(user, view)}`,
            nextStep:
              'Ask the user to confirm the amount again. Only if they agree, place the order with the new confirmationId.',
          };
        }
        const { restaurant, lines, groupCode } = cart;
        if (!decision.allowed || !restaurant) {
          return refuse(tx, decision, user, restaurant, cart.maxTotal ?? 0);
        }

        const order: OrderRow = {
          id: `ORD-${randomBytes(6).toString('hex').toUpperCase()}`,
          userId: user.id,
          restaurantId: restaurant.id,
          status: 'PLACED',
          total: snapshot.total,
          deliveryAddress: snapshot.deliveryAddress,
          etaMinutes: computeEtaMinutes(restaurant, user, maxPrep(lines)),
          placedAt: new Date(at),
          cancelledAt: null,
          groupCode,
        };
        const items: OrderItemRow[] = lines.map(({ dish, quantity }) => ({
          id: randomUUID(),
          orderId: order.id,
          dishId: dish.id,
          dishName: dish.name,
          unitPrice: dish.price,
          quantity,
        }));
        await tx.insert(orders).values(order);
        await tx.insert(orderItems).values(items);
        await resetCart(tx, user.id, new Date(at));
        if (groupCode) {
          await tx
            .update(groupSessions)
            .set({ status: 'ordered' })
            .where(eq(groupSessions.code, groupCode));
        }
        return {
          status: 'placed',
          order: toOrderView(order, restaurant, items, at),
          warnings: decision.warnings,
          message: `Order ${order.id} is placed with ${restaurant.name}. Total ${rupees(order.total)}, about ${order.etaMinutes} minutes.`,
        };
      });
      // Thrown outside the transaction so that a token burned by a changed cart stays burned.
      if (result instanceof CommerceError) throw result;
      return result;
    },

    async trackOrder(ref: UserRef, orderId: string): Promise<OrderView> {
      return requireOrder(db, ref.id, orderId);
    },

    /** Newest first. */
    async listOrders(ref: UserRef): Promise<OrderView[]> {
      return loadOrders(db, ref.id);
    },

    async cancelOrder(ref: UserRef, orderId: string): Promise<OrderView> {
      const at = now();
      // The conditions are part of the UPDATE, so two cancellations cannot both succeed.
      const cancelled = await db
        .update(orders)
        .set({ status: 'CANCELLED', cancelledAt: new Date(at) })
        .where(
          and(
            eq(orders.id, orderId),
            eq(orders.userId, ref.id),
            isNull(orders.cancelledAt),
            gt(orders.placedAt, new Date(at - CANCEL_WINDOW_MS)),
          ),
        )
        .returning({ id: orders.id });
      const order = await requireOrder(db, ref.id, orderId);
      if (cancelled.length === 1) return order;
      throw order.status === 'CANCELLED'
        ? new CommerceError('ORDER_ALREADY_CANCELLED', `Order ${orderId} is already cancelled.`)
        : new CommerceError(
            'ORDER_NOT_CANCELLABLE',
            `Order ${orderId} is ${order.status} and can no longer be cancelled.`,
            { details: { status: order.status } },
          );
    },

    /** Past orders by restaurant, most frequent first, checked against today's menu and profile. */
    async getUsualOrders(ref: UserRef, limit = 3): Promise<UsualOrder[]> {
      const user = await loadUser(db, ref);
      const past = (await loadOrders(db, user.id)).filter((o) => o.status !== 'CANCELLED');
      const usual = [...Map.groupBy(past, (o) => o.restaurant.id)]
        // `past` is newest first, so equally frequent restaurants stay in order of recency.
        .sort(([, a], [, b]) => b.length - a.length)
        .slice(0, limit);
      if (usual.length === 0) return [];
      const rows = await db
        .select({ dish: dishes, restaurant: restaurants })
        .from(dishes)
        .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
        .where(inArray(restaurants.id, usual.map(([id]) => id)));
      const menu = new Map(rows.map((r) => [r.dish.id, r]));

      return usual.map(([, history]) => {
        const { restaurant } = menu.get(history[0]!.items[0]!.dishId)!;
        const ordered = Map.groupBy(history.flatMap((o) => o.items), (i) => i.dishId);
        const usualDishes = [...ordered].map(([dishId, items]): UsualDish => {
          const dish = toPublicDish(menu.get(dishId)!.dish, restaurant, user);
          const last = items[0]!;
          const priceChanged = last.unitPrice !== dish.price;
          const notes: string[] = [];
          if (!restaurant.isOpen) notes.push(`${restaurant.name} is closed.`);
          if (priceChanged) {
            notes.push(`Price changed from ${rupees(last.unitPrice)} to ${rupees(dish.price)}.`);
          }
          if (!dish.dietCompatible) notes.push(`No longer fits your ${user.diet} diet.`);
          if (dish.allergenBlocked) {
            notes.push(`Conflicts with your allergies: ${dish.matchedAllergens.join(', ')}.`);
          }
          return {
            dish,
            timesOrdered: items.length,
            lastQuantity: last.quantity,
            lastUnitPrice: last.unitPrice,
            priceChanged,
            available: restaurant.isOpen && dish.compatible,
            notes,
          };
        });
        const available = usualDishes.filter((d) => d.available);
        return {
          restaurant: toPublicRestaurant(restaurant, user),
          orderCount: history.length,
          lastOrderedAt: history[0]!.placedAt,
          dishes: usualDishes.sort((a, b) => b.timesOrdered - a.timesOrdered),
          currentTotal: available.reduce((sum, d) => sum + d.dish.price * d.lastQuantity, 0),
          reorderable: available.length === usualDishes.length,
        };
      });
    },

    auth: createAuthService(db, now),
    chats: createChatService(db, now),
    rateLimits: createRateLimitService(db, now),
    groups: createGroupService(db, now, guardFor, viewIn),
    ...createSuggestionService(db, now),
  };
}

/** Open the database (unless given one), create the schema, seed it if needed, build the service. */
export async function createCommerceService(options: CommerceServiceOptions = {}) {
  const { db: given, now, ...dbOptions } = options;
  const handle = given ? null : await createDb(dbOptions);
  const db = given ?? handle!.db;
  try {
    await ensureSeeded(db);
  } catch (error) {
    await handle?.close();
    throw error;
  }
  return {
    ...buildCommerceService(db, now),
    db,
    /** Which engine this call opened, or null when it was given a database. */
    dbMode: handle?.mode ?? null,
    /** Closes the database if this call opened it. */
    close: async () => handle?.close(),
  };
}

export type CommerceService = Awaited<ReturnType<typeof createCommerceService>>;
export { MAX_QUANTITY };

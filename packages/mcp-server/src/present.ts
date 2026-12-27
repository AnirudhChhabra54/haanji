import type {
  CartView,
  CommerceError,
  OrderView,
  PublicDish,
  PublicRestaurant,
  RestaurantResult,
  User,
} from '@haanji/commerce';
import type { z } from 'zod';

/** Commerce views in the snake_case shape that the tools return. Only listed fields get out. */

interface Notice {
  code: string;
  message: string;
  itemId?: string;
}

export const presentNotice = ({ code, message, itemId }: Notice) => ({
  code,
  message,
  ...(itemId ? { dish_id: itemId } : {}),
});

export function presentRestaurant(r: PublicRestaurant) {
  return {
    restaurant_id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    description_sanitized: r.descriptionSanitized,
    rating: r.rating,
    price_band: r.priceBand,
    is_open: r.isOpen,
    distance_km: r.distanceKm,
  };
}

export function presentSearchResult(r: RestaurantResult) {
  return {
    ...presentRestaurant(r),
    eta_minutes: r.etaMinutes,
    top_dishes: r.topDishes.map((d) => ({
      dish_id: d.dishId,
      name: d.name,
      price: d.price,
      veg_type: d.vegType,
      spice_level: d.spiceLevel,
      rating: d.rating,
      eta_minutes: d.etaMinutes,
      allergen_note: d.allergenNote,
      warnings: d.warnings.map(presentNotice),
    })),
    matching_dishes_allowed_for_user: r.compatibleDishCount,
    matching_dishes_blocked_for_user: r.blockedDishCount,
  };
}

function blockedReason(d: PublicDish): string | null {
  const reasons: string[] = [];
  if (!d.dietCompatible) {
    const kind = d.vegType === 'veg' ? 'not Jain-friendly' : d.vegType;
    reasons.push(`Does not fit the user's diet: this dish is ${kind}.`);
  }
  if (d.allergenBlocked) {
    reasons.push(`Conflicts with the user's allergies: ${d.matchedAllergens.join(', ')}.`);
  }
  return reasons.join(' ') || null;
}

export function presentDish(d: PublicDish) {
  return {
    dish_id: d.dishId,
    name: d.name,
    price: d.price,
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens: d.allergens,
    allergen_note: d.allergenNote,
    prep_minutes: d.prepMinutes,
    eta_minutes: d.etaMinutes,
    rating: d.rating,
    allowed_for_user: d.compatible,
    blocked_reason: blockedReason(d),
    warnings: d.warnings.map(presentNotice),
  };
}

export function presentCart(cart: CartView) {
  return {
    restaurant: cart.restaurant && presentRestaurant(cart.restaurant),
    items: cart.items.map((i) => ({
      dish_id: i.dishId,
      name: i.name,
      unit_price: i.unitPrice,
      quantity: i.quantity,
      line_total: i.lineTotal,
      veg_type: i.vegType,
      jain_friendly: i.jainFriendly,
      spice_level: i.spiceLevel,
      allergens: i.allergens,
      allergen_note: i.allergenNote,
      prep_minutes: i.prepMinutes,
    })),
    subtotal: cart.subtotal,
    total: cart.total,
    eta_minutes: cart.etaMinutes,
    max_total: cart.maxTotal,
    exclude_allergens: cart.excludeAllergens,
    delivery_address: cart.deliveryAddress,
    group_code: cart.groupCode,
    warnings: cart.warnings.map(presentNotice),
    /** Problems that will stop preview_order. */
    blockers: cart.blockers.map(presentNotice),
  };
}

export function presentOrder(o: OrderView) {
  return {
    order_id: o.orderId,
    status: o.status,
    restaurant: { restaurant_id: o.restaurant.id, name: o.restaurant.name },
    items: o.items.map((i) => ({
      dish_id: i.dishId,
      name: i.name,
      unit_price: i.unitPrice,
      quantity: i.quantity,
      line_total: i.lineTotal,
    })),
    total: o.total,
    delivery_address: o.deliveryAddress,
    eta_minutes: o.etaMinutes,
    placed_at: o.placedAt,
    cancelled_at: o.cancelledAt,
    cancellable: o.cancellable,
    final: o.final,
    next_change_at: o.nextChangeAt,
    timeline: o.timeline,
    group_code: o.groupCode,
  };
}

/** Listed field by field so that a new user column is never exposed by default. */
export function presentProfile(user: User) {
  return {
    name: user.name,
    city: user.city,
    address: user.address,
    diet: user.diet,
    allergens: user.allergens,
    default_budget: user.defaultBudget,
  };
}

const snakeCase = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export function presentDetails(error: CommerceError): Record<string, unknown> {
  const { alternatives, ...rest } = error.details;
  return {
    ...Object.fromEntries(Object.entries(rest).map(([key, value]) => [snakeCase(key), value])),
    ...(alternatives ? { alternatives: (alternatives as PublicDish[]).map(presentDish) } : {}),
    ...(error.violations.length ? { violations: error.violations.map(presentNotice) } : {}),
    ...(error.warnings.length ? { warnings: error.warnings.map(presentNotice) } : {}),
  };
}

export const presentIssues = (error: z.ZodError) =>
  error.issues.map(({ path, message }) => ({ path: path.join('.'), message }));

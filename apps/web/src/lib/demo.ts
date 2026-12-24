import { buildCommerceService, type CommerceService } from '@haanji/commerce';
import { demoEmail } from './session';

const DAY_MS = 24 * 60 * 60 * 1000;
const BUDGET = 600;

/**
 * A new demo account with three delivered orders, so that "Your usual" has something to show.
 * Each order goes through the normal cart, preview and place steps with the clock set back.
 */
export async function createDemoAccount(commerce: CommerceService) {
  const { user, sessionToken } = await commerce.auth.signup({
    email: demoEmail(),
    password: crypto.randomUUID(),
    name: 'Demo guest',
    city: 'Bengaluru',
    address: '14, 12th Main Road, Indiranagar, Bengaluru 560038',
    diet: 'veg',
    allergens: ['peanut'],
    defaultBudget: BUDGET,
  });

  // "Medu Vada" and "Medu Vada (Large)" are the same dish to a person, so keep one of them.
  const baseName = (name: string) => name.replace(/ \(.*\)$/, '');
  const [favourite, other] = (
    await commerce.searchRestaurants(user, { openOnly: true, maxPrice: 300, minSpice: 2 })
  )
    .map(({ topDishes }) => [...new Map(topDishes.map((d) => [baseName(d.name), d])).values()])
    .filter((picks) => picks.length >= 2);
  const visits = [
    { from: other, daysAgo: 9, dishes: 1 },
    { from: favourite, daysAgo: 6, dishes: 2 },
    { from: favourite, daysAgo: 2, dishes: 2 },
  ];
  for (const { from, daysAgo, dishes } of visits) {
    if (!from) continue;
    const past = buildCommerceService(commerce.db, () => Date.now() - daysAgo * DAY_MS);
    for (const dish of from.slice(0, dishes)) {
      await past.addToCart(user, { dishId: dish.dishId });
    }
    const { confirmationId } = await past.previewOrder(user, { acknowledgeOverBudget: true });
    await past.placeOrder(user, { confirmationId });
  }
  return { user, sessionToken };
}

import { getCommerce } from '@/lib/commerce';
import { userRoute } from '@/lib/http';

export const GET = userRoute(async (user) =>
  Response.json({ cart: await (await getCommerce()).viewCart(user) }),
);

export const DELETE = userRoute(async (user) =>
  Response.json({ cart: await (await getCommerce()).clearCart(user) }),
);

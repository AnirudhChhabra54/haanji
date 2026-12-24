import { getCommerce } from '@/lib/commerce';
import { userRoute } from '@/lib/http';

/** Past favourites, checked against today's prices, opening status and the user's profile. */
export const GET = userRoute(async (user) =>
  Response.json({ usual: await (await getCommerce()).getUsualOrders(user) }),
);

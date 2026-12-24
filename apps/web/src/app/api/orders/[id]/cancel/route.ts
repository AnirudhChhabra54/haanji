import { getCommerce } from '@/lib/commerce';
import { userRoute } from '@/lib/http';

export const POST = userRoute<{ id: string }>(async (user, _request, { id }) =>
  Response.json({ order: await (await getCommerce()).cancelOrder(user, id) }),
);

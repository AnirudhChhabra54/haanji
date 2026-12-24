import { getCommerce } from '@/lib/commerce';
import { userRoute } from '@/lib/http';

export const GET = userRoute<{ id: string }>(async (user, _request, { id }) =>
  Response.json({ order: await (await getCommerce()).trackOrder(user, id) }),
);

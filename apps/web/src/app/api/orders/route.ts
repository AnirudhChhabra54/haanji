import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { readBody, userRoute } from '@/lib/http';
import { id } from '@/lib/schemas';

export const GET = userRoute(async (user) =>
  Response.json({ orders: await (await getCommerce()).listOrders(user) }),
);

// Strict, so that an attempt to pass an address is refused and not silently ignored.
const body = z.strictObject({ confirmationId: id });

/** For the "Haan ji" button. Over ₹2,000 the first call only returns a second confirmation id. */
export const POST = userRoute(async (user, request) => {
  const result = await (await getCommerce()).placeOrder(user, await readBody(request, body));
  return Response.json(result, { status: result.status === 'placed' ? 201 : 200 });
});

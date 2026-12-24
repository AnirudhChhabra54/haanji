import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { readBody, userRoute } from '@/lib/http';
import { amount, id, quantity } from '@/lib/schemas';

const body = z.strictObject({
  dishId: id,
  quantity: quantity.default(1),
  maxTotal: amount.nullable().optional(),
});

export const POST = userRoute(async (user, request) => {
  const input = await readBody(request, body);
  return Response.json({ cart: await (await getCommerce()).addToCart(user, input) });
});

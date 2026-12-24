import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { readBody, userRoute } from '@/lib/http';
import { quantity } from '@/lib/schemas';

/** Sets the exact quantity; 0 removes the dish. */
export const PATCH = userRoute<{ dishId: string }>(async (user, request, { dishId }) => {
  const body = await readBody(request, z.strictObject({ quantity }));
  const cart = await (await getCommerce()).updateCartItem(user, { dishId, ...body });
  return Response.json({ cart });
});

import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { readBody, userRoute } from '@/lib/http';
import { amount } from '@/lib/schemas';

const body = z.strictObject({
  acknowledgeOverBudget: z.boolean().optional(),
  maxTotal: amount.nullable().optional(),
});

/** Checks the cart and issues a confirmation id. Nothing is ordered. */
export const POST = userRoute(async (user, request) => {
  const input = await readBody(request, body);
  return Response.json({ preview: await (await getCommerce()).previewOrder(user, input) });
});

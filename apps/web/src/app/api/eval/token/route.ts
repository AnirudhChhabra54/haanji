import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { readBody, route } from '@/lib/http';
import { evalTokenLimiter } from '@/lib/rate-limit';
import { allergens, amount, diet } from '@/lib/schemas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const body = z.object({
  diet,
  allergens,
  city: z.string().max(60),
  budget: amount.nullable().optional(),
});

/** A new isolated user with this profile, and a token that works on `/mcp`. */
export const POST = route(
  async (request) => {
    const input = await readBody(request, body);
    const { token } = await (await getCommerce()).auth.createEvalUserAndToken(input);
    return Response.json({ token });
  },
  { limiter: evalTokenLimiter, allowCrossSite: true },
);

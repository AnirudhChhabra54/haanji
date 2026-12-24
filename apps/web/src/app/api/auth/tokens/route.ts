import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { readBody, userRoute } from '@/lib/http';

export const GET = userRoute(async (user) =>
  Response.json({ tokens: await (await getCommerce()).auth.listMcpTokens(user.id) }),
);

/** The only response that contains the full token. */
export const POST = userRoute(async (user, request) => {
  const { label } = await readBody(request, z.strictObject({ label: z.string().max(80).optional() }));
  const created = await (await getCommerce()).auth.createMcpToken(user.id, label);
  return Response.json(created, { status: 201 });
});

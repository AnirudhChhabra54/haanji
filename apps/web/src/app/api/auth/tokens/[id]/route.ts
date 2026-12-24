import { getCommerce } from '@/lib/commerce';
import { userRoute } from '@/lib/http';

export const DELETE = userRoute<{ id: string }>(async (user, _request, { id }) => {
  await (await getCommerce()).auth.revokeMcpToken(user.id, id);
  return Response.json({ ok: true });
});

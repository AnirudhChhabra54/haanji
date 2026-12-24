import { getCommerce } from '@/lib/commerce';
import { readBody, userRoute } from '@/lib/http';
import { profile } from '@/lib/schemas';
import { publicUser } from '@/lib/session';

/** Any change also cancels a waiting order confirmation. */
export const PATCH = userRoute(async (user, request) => {
  const changes = await readBody(request, profile);
  const updated = await (await getCommerce()).auth.updateUserProfile(user.id, changes);
  return Response.json({ user: publicUser(updated) });
});

import { route } from '@/lib/http';
import { getSessionUser, publicUser } from '@/lib/session';

/** `{ user: null }` when signed out, so that the first page load is not an error. */
export const GET = route(async (request) => {
  const user = await getSessionUser(request);
  return Response.json({ user: user && publicUser(user) });
});

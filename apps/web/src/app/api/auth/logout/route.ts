import { getCommerce } from '@/lib/commerce';
import { route } from '@/lib/http';
import { SESSION_COOKIE, clearSessionCookie, readCookie } from '@/lib/session';

export const POST = route(async (request) => {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) await (await getCommerce()).auth.logout(token);
  return Response.json({ ok: true }, { headers: { 'Set-Cookie': clearSessionCookie(request) } });
});

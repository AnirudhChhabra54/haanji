import { getCommerce } from '@/lib/commerce';
import { createDemoAccount } from '@/lib/demo';
import { route } from '@/lib/http';
import { authLimiter } from '@/lib/rate-limit';
import { publicUser, sessionCookie } from '@/lib/session';

/** A fresh demo account with past orders, already signed in. */
export const POST = route(
  async (request) => {
    const { user, sessionToken } = await createDemoAccount(await getCommerce());
    return Response.json(
      { user: publicUser(user) },
      { status: 201, headers: { 'Set-Cookie': sessionCookie(request, sessionToken) } },
    );
  },
  { limiter: authLimiter },
);

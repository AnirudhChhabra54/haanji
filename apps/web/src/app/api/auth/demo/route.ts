import { getCommerce } from '@/lib/commerce';
import { createDemoAccount } from '@/lib/demo';
import { HttpError, limitShared, route } from '@/lib/http';
import { HOUR, authLimiter, clientIp } from '@/lib/rate-limit';
import { publicUser, sessionCookie } from '@/lib/session';

/** A fresh demo account with past orders, already signed in. `ALLOW_DEMO_MODE=false` turns it off. */
export const POST = route(
  async (request) => {
    if (process.env.ALLOW_DEMO_MODE?.trim().toLowerCase() === 'false') {
      throw new HttpError(403, 'DEMO_DISABLED', 'Demo accounts are turned off here. Sign up instead.');
    }
    const commerce = await getCommerce();
    await limitShared(commerce, `demo:ip:${clientIp(request)}`, 30, HOUR);
    const { user, sessionToken } = await createDemoAccount(commerce);
    return Response.json(
      { user: publicUser(user) },
      { status: 201, headers: { 'Set-Cookie': sessionCookie(request, sessionToken) } },
    );
  },
  { limiter: authLimiter },
);

import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { readBody, route } from '@/lib/http';
import { authLimiter } from '@/lib/rate-limit';
import { publicUser, sessionCookie } from '@/lib/session';

const body = z.strictObject({ email: z.string().max(254), password: z.string().max(200) });

export const POST = route(
  async (request) => {
    const input = await readBody(request, body);
    const { user, sessionToken } = await (await getCommerce()).auth.login(input);
    return Response.json(
      { user: publicUser(user) },
      { headers: { 'Set-Cookie': sessionCookie(request, sessionToken) } },
    );
  },
  { limiter: authLimiter },
);

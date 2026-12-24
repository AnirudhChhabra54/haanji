import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { readBody, route } from '@/lib/http';
import { authLimiter } from '@/lib/rate-limit';
import { profile } from '@/lib/schemas';
import { publicUser, sessionCookie } from '@/lib/session';

const body = profile.extend({ email: z.string().max(254), password: z.string().max(200) });

export const POST = route(
  async (request) => {
    const input = await readBody(request, body);
    const { user, sessionToken } = await (await getCommerce()).auth.signup(input);
    return Response.json(
      { user: publicUser(user) },
      { status: 201, headers: { 'Set-Cookie': sessionCookie(request, sessionToken) } },
    );
  },
  { limiter: authLimiter },
);

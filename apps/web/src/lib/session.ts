import { SESSION_TTL_MS, type User } from '@haanji/commerce';
import { getCommerce } from './commerce';

export const SESSION_COOKIE = 'haanji_session';

export function readCookie(request: Request, name: string): string | null {
  for (const pair of (request.headers.get('cookie') ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim() || null;
  }
  return null;
}

/** `next start` on http://localhost runs in production mode too, so check the protocol as well. */
function isHttps(request: Request): boolean {
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  return (forwarded ?? new URL(request.url).protocol.replace(':', '')) === 'https';
}

export function cookieHeader(
  request: Request,
  name: string,
  value: string,
  maxAgeSeconds: number,
): string {
  const secure = process.env.NODE_ENV === 'production' && isHttps(request);
  return `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export const sessionCookie = (request: Request, token: string): string =>
  cookieHeader(request, SESSION_COOKIE, token, SESSION_TTL_MS / 1000);

export const clearSessionCookie = (request: Request): string =>
  cookieHeader(request, SESSION_COOKIE, '', 0);

export async function getSessionUser(request: Request): Promise<User | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  return (await getCommerce()).auth.getUserBySessionToken(token);
}

const DEMO_DOMAIN = '@demo.haanji.invalid';
export const demoEmail = (): string => `demo-${crypto.randomUUID()}${DEMO_DOMAIN}`;

/** Listed field by field so that a new user column is never exposed by default. */
export function publicUser(user: User) {
  return {
    name: user.name,
    email: user.email,
    city: user.city,
    address: user.address,
    diet: user.diet,
    allergens: user.allergens,
    defaultBudget: user.defaultBudget,
    isDemo: user.email.endsWith(DEMO_DOMAIN),
  };
}
export type PublicUser = ReturnType<typeof publicUser>;

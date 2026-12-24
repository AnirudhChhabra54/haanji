import { CommerceError, type User } from '@haanji/commerce';
import { z } from 'zod';
import { clientIp, type RateLimiter } from './rate-limit';
import { getSessionUser } from './session';

/** The body of every failed API response. */
export interface ApiErrorBody {
  code: string;
  message: string;
  remediation?: string;
  violations?: { code: string; message: string; itemId?: string }[];
  warnings?: { code: string; message: string; itemId?: string }[];
  details?: Record<string, unknown>;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

const STATUS: Record<string, number> = {
  VALIDATION_ERROR: 400,
  INVALID_CREDENTIALS: 401,
  GROUP_HOST_ONLY: 403,
  ITEM_NOT_IN_CART: 404,
  EMAIL_TAKEN: 409,
  CART_RESTAURANT_CONFLICT: 409,
  CART_NOT_EMPTY: 409,
  GROUP_NOT_OPEN: 409,
  GROUP_FULL: 409,
  ORDER_ALREADY_CANCELLED: 409,
  ORDER_NOT_CANCELLABLE: 409,
};

/** Guardrail refusals, such as ALLERGEN_CONFLICT, are 422: understood, but not allowed. */
function statusOf(code: string): number {
  if (STATUS[code]) return STATUS[code];
  if (code.endsWith('_NOT_FOUND')) return 404;
  return code.startsWith('CONFIRMATION_') ? 409 : 422;
}

export const toErrorBody = (error: CommerceError): ApiErrorBody => error.toJSON();

/** Drizzle appends query parameters to its messages, and those can be personal. Leave them out. */
export function logUnexpected(where: string, error: unknown): void {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const text = cause instanceof Error ? `${cause.name}: ${cause.message}` : 'non-error thrown';
  console.error(`[haanji-web] ${where} failed: ${text.split('\nparams:')[0]}`);
}

function errorResponse(request: Request, error: unknown): Response {
  if (error instanceof CommerceError) {
    return Response.json({ error: toErrorBody(error) }, { status: statusOf(error.code) });
  }
  if (error instanceof HttpError) {
    const { code, message, status, headers } = error;
    return Response.json({ error: { code, message } }, { status, headers });
  }
  if (error instanceof z.ZodError) {
    const message = error.issues
      .map(({ path, message: text }) => (path.length ? `${path.join('.')}: ${text}` : text))
      .join('; ');
    return Response.json({ error: { code: 'VALIDATION_ERROR', message } }, { status: 400 });
  }
  logUnexpected(`${request.method} ${new URL(request.url).pathname}`, error);
  return Response.json(
    { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' } },
    { status: 500 },
  );
}

/** With SameSite=Lax cookies this is a second line of defence against cross-site requests. */
function rejectCrossSite(request: Request): void {
  const origin = request.headers.get('origin');
  if (!origin || request.method === 'GET' || request.method === 'HEAD') return;
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (host && URL.parse(origin)?.host !== host) {
    throw new HttpError(403, 'CROSS_SITE_REQUEST', 'This request came from another site.');
  }
}

interface Context<P> {
  params: Promise<P>;
}
type NoParams = Record<never, string>;

interface RouteOptions {
  /** Requests per IP address. */
  limiter?: RateLimiter;
  /** For endpoints that do not use cookies. */
  allowCrossSite?: boolean;
}

export function limit(limiter: RateLimiter, key: string): void {
  const wait = limiter.take(key);
  if (wait > 0) {
    throw new HttpError(429, 'RATE_LIMITED', `Too many requests. Try again in ${wait} seconds.`, {
      'Retry-After': String(wait),
    });
  }
}

/** A public route: errors become `{ error: { code, message, ... } }`, and nothing is cached. */
export function route<P = NoParams>(
  handler: (request: Request, params: P) => Promise<Response>,
  { limiter, allowCrossSite }: RouteOptions = {},
) {
  return async (request: Request, context: Context<P>): Promise<Response> => {
    let response: Response;
    try {
      if (!allowCrossSite) rejectCrossSite(request);
      if (limiter) limit(limiter, clientIp(request));
      response = await handler(request, await context.params);
    } catch (error) {
      response = errorResponse(request, error);
    }
    if (!response.headers.has('cache-control')) response.headers.set('cache-control', 'no-store');
    return response;
  };
}

/** A route for the signed-in user. */
export const userRoute = <P = NoParams>(
  handler: (user: User, request: Request, params: P) => Promise<Response>,
) =>
  route<P>(async (request, params) => {
    const user = await getSessionUser(request);
    if (!user) throw new HttpError(401, 'NOT_SIGNED_IN', 'Sign in to continue.');
    return handler(user, request, params);
  });

/** Validate the JSON body. An absent body counts as `{}`. */
export async function readBody<S extends z.ZodType>(request: Request, schema: S): Promise<z.output<S>> {
  const text = await request.text();
  let body: unknown = {};
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'VALIDATION_ERROR', 'The request body is not valid JSON.');
    }
  }
  return schema.parse(body);
}

export const readQuery = <S extends z.ZodType>(request: Request, schema: S): z.output<S> =>
  schema.parse(Object.fromEntries(new URL(request.url).searchParams));

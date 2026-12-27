import { CommerceError, type CommerceService, type User } from '@haanji/commerce';
import { z } from 'zod';
import { id } from './schemas';
import { MINUTE, clientIp, type RateLimiter } from './rate-limit';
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
  GROUP_EDIT_FORBIDDEN: 403,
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
  /** In a production build, Next.js resolves this to undefined for a path without parameters. */
  params: Promise<P>;
}
type NoParams = Record<never, string>;

interface RouteOptions {
  /** Requests per IP address. */
  limiter?: RateLimiter;
  /** For endpoints that do not use cookies. */
  allowCrossSite?: boolean;
}

const tooMany = (wait: number, message = `Too many requests. Try again in ${wait} seconds.`) =>
  new HttpError(429, 'RATE_LIMITED', message, { 'Retry-After': String(wait) });

export function limit(limiter: RateLimiter, key: string): void {
  const wait = limiter.take(key);
  if (wait > 0) throw tooMany(wait);
}

/** Like `limit`, but counted in the database, so it holds across all server instances. */
export async function limitShared(
  { rateLimits }: CommerceService,
  key: string,
  max: number,
  windowMs: number = MINUTE,
  message?: string,
): Promise<void> {
  const wait = await rateLimits.take(key, max, windowMs);
  if (wait > 0) throw tooMany(wait, message);
}

/** Far above any real request. Without a limit, one large body could exhaust the server's memory. */
export const MAX_BODY_BYTES = 64 * 1024;

export async function readBytes(request: Request, max: number): Promise<Buffer<ArrayBuffer>> {
  const tooLarge = () =>
    new HttpError(413, 'PAYLOAD_TOO_LARGE', `The request body is over ${max} bytes.`);
  if (Number(request.headers.get('content-length')) > max) throw tooLarge();
  if (!request.body) return Buffer.alloc(0);
  // The header can be missing, so count as well. Leaving the loop early cancels the stream.
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Postgres cannot store NUL or half a surrogate pair. Refuse them here, or they become a 500. */
function requireStorable(value: unknown): unknown {
  if (typeof value === 'string' && /[\0\p{Surrogate}]/u.test(value)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'The request contains invalid characters.');
  }
  return value;
}

const pathParams = z.record(z.string(), id);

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
      const params = pathParams.parse((await context.params) ?? {});
      Object.values(params).forEach(requireStorable);
      response = await handler(request, params as P);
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
  const text = new TextDecoder().decode(await readBytes(request, MAX_BODY_BYTES));
  let body: unknown = {};
  if (text.trim()) {
    try {
      body = JSON.parse(text, (_key, value) => requireStorable(value));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, 'VALIDATION_ERROR', 'The request body is not valid JSON.');
    }
  }
  return schema.parse(body);
}

export const readQuery = <S extends z.ZodType>(request: Request, schema: S): z.output<S> =>
  schema.parse(
    Object.fromEntries(
      [...new URL(request.url).searchParams].map(([key, value]) => [key, requireStorable(value)]),
    ),
  );

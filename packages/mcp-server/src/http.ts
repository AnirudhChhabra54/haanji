import type { CommerceService } from '@haanji/commerce';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { logUnexpected } from './log.js';
import { createHaanjiMcpServer } from './server.js';

// Any origin is safe: access needs a bearer token, and no cookies are read.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID',
  'Access-Control-Expose-Headers': 'WWW-Authenticate',
  'Access-Control-Max-Age': '86400',
};

const rpcError = (
  status: number,
  code: number,
  message: string,
  headers: Record<string, string> = {},
): Response => Response.json({ jsonrpc: '2.0', error: { code, message }, id: null }, { status, headers });

const bearerToken = (request: Request): string | null =>
  /^Bearer +(\S+)$/i.exec(request.headers.get('authorization')?.trim() ?? '')?.[1] ?? null;

/**
 * The SDK insists on `Accept: application/json, text/event-stream`. Replies here are always JSON,
 * so clients that accept only JSON (curl, simple scripts) are served too.
 */
function relaxAccept(request: Request): Request {
  const accept = request.headers.get('accept') ?? '*/*';
  if (!/application\/(?:json|\*)|\*\/\*/i.test(accept)) return request;
  const headers = new Headers(request.headers);
  headers.set('accept', 'application/json, text/event-stream');
  return new Request(request, { headers });
}

async function handlePost(request: Request, commerce: CommerceService): Promise<Response> {
  const token = bearerToken(request);
  const user = await commerce.auth.getUserByMcpToken(token);
  if (!user) {
    return rpcError(
      401,
      -32001,
      token
        ? 'Unauthorized: the bearer token is invalid or has been revoked.'
        : 'Unauthorized: send "Authorization: Bearer <token>".',
      { 'WWW-Authenticate': token ? 'Bearer error="invalid_token"' : 'Bearer' },
    );
  }
  // A server and transport per request: nothing survives in memory between requests.
  const server = createHaanjiMcpServer({ commerce, user });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(relaxAccept(request));
  } finally {
    await server.close();
  }
}

async function route(request: Request, commerce: CommerceService): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (request.method !== 'POST') {
    return rpcError(405, -32000, 'Method not allowed: this server is stateless, use POST.', {
      Allow: 'POST, OPTIONS',
    });
  }
  try {
    return await handlePost(request, commerce);
  } catch (error) {
    logUnexpected('request', error);
    return rpcError(500, -32603, 'Internal server error');
  }
}

const withCors = (response: Response): Response => {
  for (const [name, value] of Object.entries(CORS_HEADERS)) response.headers.set(name, value);
  return response;
};

/** A JSON-RPC error for hosts that refuse a request before it gets here, e.g. by rate limit. */
export const mcpErrorResponse = (
  status: number,
  code: number,
  message: string,
  headers?: Record<string, string>,
): Response => withCors(rpcError(status, code, message, headers));

/** Serve one stateless Streamable HTTP request. Works as a Next.js route handler for any method. */
export async function handleMcpHttpRequest(
  request: Request,
  commerce: CommerceService,
): Promise<Response> {
  return withCors(await route(request, commerce));
}

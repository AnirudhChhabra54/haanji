import { hashToken } from '@haanji/commerce';
import { handleMcpHttpRequest, mcpErrorResponse } from '@haanji/mcp-server';
import { getCommerce } from '@/lib/commerce';
import { HttpError, MAX_BODY_BYTES, limit, logUnexpected, readBytes } from '@/lib/http';
import { clientIp, mcpIpLimiter, mcpTokenLimiter } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Stateless Streamable HTTP. It reads bearer tokens only, never cookies. */
async function handle(request: Request): Promise<Response> {
  try {
    if (request.method !== 'POST') return await handleMcpHttpRequest(request, await getCommerce());
    limit(mcpIpLimiter, clientIp(request));
    const authorization = request.headers.get('authorization');
    if (authorization) limit(mcpTokenLimiter, hashToken(authorization));
    const body = await readBytes(request, MAX_BODY_BYTES);
    const { url, method, headers, signal } = request;
    return await handleMcpHttpRequest(
      new Request(url, { method, headers, signal, body }),
      await getCommerce(),
    );
  } catch (error) {
    if (error instanceof HttpError) {
      return mcpErrorResponse(error.status, -32000, error.message, error.headers);
    }
    logUnexpected('/mcp', error);
    return mcpErrorResponse(503, -32603, 'The service is starting or unavailable. Try again shortly.', {
      'Retry-After': '5',
    });
  }
}

export { handle as DELETE, handle as GET, handle as OPTIONS, handle as POST };

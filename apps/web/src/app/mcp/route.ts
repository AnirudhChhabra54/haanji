import { handleMcpHttpRequest } from '@haanji/mcp-server';
import { getCommerce } from '@/lib/commerce';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Stateless Streamable HTTP. It reads bearer tokens only, never cookies. */
const handle = async (request: Request): Promise<Response> =>
  handleMcpHttpRequest(request, await getCommerce());

export { handle as DELETE, handle as GET, handle as OPTIONS, handle as POST };

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Readable } from 'node:stream';
import type { CommerceService } from '@haanji/commerce';
import { handleMcpHttpRequest } from './http.js';

function toWebRequest(req: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(new URL(req.url ?? '/', 'http://localhost'), {
    method: req.method,
    headers,
    ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } : {}),
  });
}

/** `handleMcpHttpRequest` at `/mcp` on a plain Node server, for local development and tests. */
export function createNodeMcpServer(commerce: CommerceService): Server {
  return createServer(async (req, res) => {
    try {
      const request = toWebRequest(req);
      const response =
        new URL(request.url).pathname === '/mcp'
          ? await handleMcpHttpRequest(request, commerce)
          : new Response('Not found', { status: 404 });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(400).end();
    }
  });
}

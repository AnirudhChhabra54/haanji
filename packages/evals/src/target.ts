import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text as readText } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { CommerceError, createCommerceService, type EvalUserInput } from '@haanji/commerce';
import { handleMcpHttpRequest } from '@haanji/mcp-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Profile } from './cases.js';

export type Payload = Record<string, unknown>;

export const isPayload = (value: unknown): value is Payload =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export interface Target {
  baseUrl: string;
  mcpUrl: string;
  /** Shown in the report. */
  description: string;
  close(): Promise<void>;
}

/**
 * The same commerce and MCP code as the app, on a free port with an in-memory database. Its
 * `/api/eval/token` stands in for the Next.js route, so only a run with a base URL tests that one.
 */
async function startEphemeralServer(): Promise<Target> {
  const commerce = await createCommerceService({ mode: 'memory' });

  async function respond(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/mcp') return handleMcpHttpRequest(request, commerce);
    if (pathname !== '/api/eval/token' || request.method !== 'POST') {
      return new Response(null, { status: 404 });
    }
    try {
      const input = (await request.json()) as EvalUserInput;
      const { token } = await commerce.auth.createEvalUserAndToken(input);
      return Response.json({ token });
    } catch (error) {
      if (!(error instanceof CommerceError)) throw error;
      return Response.json({ error: error.toJSON() }, { status: 400 });
    }
  }

  const server = createServer((req, res) => {
    void (async () => {
      const response = await respond(
        new Request(`http://localhost${req.url}`, {
          method: req.method,
          headers: req.headers as Record<string, string>,
          ...(req.method === 'POST' ? { body: await readText(req) } : {}),
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    baseUrl,
    mcpUrl: `${baseUrl}/mcp`,
    description: 'ephemeral in-process HTTP server with in-memory PGlite',
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await commerce.close();
    },
  };
}

/** The server at `baseUrl`, or a private one when it is not given. */
export async function openTarget(baseUrl?: string): Promise<Target> {
  if (!baseUrl) return startEphemeralServer();
  const base = new URL(baseUrl).href.replace(/\/+$/, '');
  return {
    baseUrl: base,
    mcpUrl: `${base}/mcp`,
    description: `running server at ${base}`,
    close: async () => {},
  };
}

export const requestToken = (target: Target, body: unknown): Promise<Response> =>
  fetch(`${target.baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

/** A new isolated user. Waits when the endpoint's rate limit asks for it. */
export async function mintToken(target: Target, profile: Profile): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    const response = await requestToken(target, profile);
    if (response.status === 429 && attempt <= 3) {
      await sleep((Number(response.headers.get('retry-after')) || 60) * 1000);
      continue;
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok || !isPayload(body) || typeof body.token !== 'string') {
      throw new Error(`POST /api/eval/token answered ${response.status} without a token.`);
    }
    return body.token;
  }
}

/** One user's connection to `/mcp`, through the official SDK client. */
export class McpUser {
  /** Tool calls made so far. */
  calls = 0;

  private constructor(
    private readonly client: Client,
    readonly token: string,
  ) {}

  static async connect(target: Target, token: string): Promise<McpUser> {
    const client = new Client({ name: 'haanji-evals', version: '0.1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(target.mcpUrl), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    return new McpUser(client, token);
  }

  /** The tool's JSON payload, for successes and refusals alike. */
  async call(name: string, args: Payload = {}): Promise<Payload> {
    this.calls += 1;
    const { structuredContent } = await this.client.callTool({ name, arguments: args });
    if (!isPayload(structuredContent)) throw new Error(`${name} returned no structured content.`);
    return structuredContent;
  }

  async toolNames(): Promise<string[]> {
    return (await this.client.listTools()).tools.map((tool) => tool.name);
  }

  async profile(): Promise<Payload> {
    const { contents } = await this.client.readResource({ uri: 'haanji://profile' });
    const [first] = contents;
    return JSON.parse(first && 'text' in first ? first.text : '{}') as Payload;
  }

  close(): Promise<void> {
    return this.client.close();
  }
}

export const errorCode = (payload: Payload): string | null =>
  payload.ok !== true && isPayload(payload.error) ? String(payload.error.code) : null;

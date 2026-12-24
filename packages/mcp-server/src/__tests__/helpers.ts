import type { AddressInfo } from 'node:net';
import { createCommerceService, type CommerceService, type EvalUserInput, type User } from '@haanji/commerce';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect } from 'vitest';
import { createNodeMcpServer } from '../node-http.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export interface TestUser {
  user: User;
  token: string;
  client: Client;
  /** Call a tool that must succeed. */
  ok(name: string, args?: Record<string, unknown>): Promise<Json>;
  /** Call a tool that must be refused with `code`; returns the error. */
  refused(code: string, name: string, args?: Record<string, unknown>): Promise<Json>;
}

export interface Harness {
  commerce: CommerceService;
  url: URL;
  clock: { advance(seconds: number): void };
  newUser(profile?: Partial<EvalUserInput>): Promise<TestUser>;
  connect(token: string): Promise<Client>;
  post(body: unknown, headers?: Record<string, string>): Promise<Response>;
  close(): Promise<void>;
}

/** The full dataset in memory behind a real HTTP server, used through the official SDK client. */
export async function createHarness(): Promise<Harness> {
  let now = Date.UTC(2026, 0, 15, 7);
  const commerce = await createCommerceService({ mode: 'memory', now: () => now });
  const server = createNodeMcpServer(commerce);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  const clients: Client[] = [];

  async function connect(token: string): Promise<Client> {
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    clients.push(client);
    return client;
  }

  return {
    commerce,
    url,
    connect,
    clock: { advance: (seconds) => void (now += seconds * 1000) },
    async newUser(profile = {}) {
      const { user, token } = await commerce.auth.createEvalUserAndToken({
        diet: 'nonveg',
        allergens: [],
        city: 'Bengaluru',
        ...profile,
      });
      const client = await connect(token);
      async function call(name: string, args: Record<string, unknown>) {
        const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
        const [content] = result.content;
        const payload = JSON.parse(content?.type === 'text' ? content.text : '');
        expect(result.structuredContent).toEqual(payload);
        return { payload, isError: result.isError ?? false };
      }
      return {
        user,
        token,
        client,
        async ok(name, args = {}) {
          const { payload, isError } = await call(name, args);
          expect(payload).toMatchObject({ ok: true });
          expect(isError).toBe(false);
          return payload;
        },
        async refused(code, name, args = {}) {
          const { payload, isError } = await call(name, args);
          expect(payload).toMatchObject({
            ok: false,
            error: { code, message: expect.any(String), remediation: expect.any(String) },
          });
          expect(isError).toBe(true);
          return payload.error;
        },
      };
    },
    post: (body, headers = {}) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    async close() {
      await Promise.all(clients.map((c) => c.close()));
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await commerce.close();
    },
  };
}

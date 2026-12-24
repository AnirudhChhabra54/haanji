import { CommerceError } from '@haanji/commerce';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TOOL_NAMES, createHaanjiMcpServer, formatMcpError, handleMcpHttpRequest } from '../index.js';
import { createHarness, type Harness, type Json } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('authentication', () => {
  it.each<[string, Record<string, string>]>([
    ['no header', {}],
    ['an empty token', { Authorization: 'Bearer ' }],
    ['another scheme', { Authorization: 'Basic abc' }],
    ['an unknown token', bearer('hj_eval_made_up')],
  ])('refuses %s', async (_, headers) => {
    const res = await h.post(listTools, headers);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
    expect(await res.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32001 } });
  });

  it('stops accepting a token as soon as it is revoked', async () => {
    const { user, token, client } = await h.newUser();
    expect((await h.post(listTools, bearer(token))).status).toBe(200);
    const [info] = await h.commerce.auth.listMcpTokens(user.id);
    await h.commerce.auth.revokeMcpToken(user.id, info!.id);
    expect((await h.post(listTools, bearer(token))).status).toBe(401);
    await expect(client.listTools()).rejects.toThrow();
  });

  it('rejects the SDK client without a valid token', async () => {
    await expect(h.connect('nope')).rejects.toThrow();
  });
});

describe('protocol', () => {
  it.each(['GET', 'DELETE', 'PUT'])('answers %s with 405', async (method) => {
    const res = await fetch(h.url, { method });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toContain('POST');
  });

  it('answers a CORS preflight, and marks errors as readable across origins', async () => {
    const res = await fetch(h.url, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-headers')).toContain('Authorization');
    expect((await h.post(listTools)).headers.get('access-control-allow-origin')).toBe('*');
  });

  it.each(['application/json', '*/*', 'application/json, text/event-stream'])(
    'replies with JSON, without a session or an initialize call, for Accept: %s',
    async (accept) => {
      const { token } = await h.newUser();
      const res = await h.post(listTools, { ...bearer(token), Accept: accept });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(res.headers.get('mcp-session-id')).toBeNull();
      expect(((await res.json()) as Json).result.tools).toHaveLength(10);
    },
  );

  it('rejects malformed JSON and accepts notifications', async () => {
    const { token } = await h.newUser();
    expect((await h.post('{nope', bearer(token))).status).toBe(400);
    const note = { jsonrpc: '2.0', method: 'notifications/initialized' };
    expect((await h.post(note, bearer(token))).status).toBe(202);
  });

  it('hides internal failures', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = {
      auth: { getUserByMcpToken: () => Promise.reject(new Error('secret dsn')) },
    } as unknown as Harness['commerce'];
    const request = new Request(h.url, { method: 'POST', headers: bearer('x'), body: '{}' });
    const res = await handleMcpHttpRequest(request, broken);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret');
    expect(JSON.stringify(formatMcpError(new Error('secret dsn')))).not.toContain('secret');
    log.mockRestore();
  });
});

describe('tool list', () => {
  it('has exactly the 10 tools, documented and strict', async () => {
    const { client } = await h.newUser();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      'search_restaurants',
      'get_menu',
      'add_to_cart',
      'view_cart',
      'preview_order',
      'place_order',
      'track_order',
      'cancel_order',
      'update_cart_item',
      'clear_cart',
    ]);
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    for (const tool of tools) {
      expect(tool.description!.length).toBeGreaterThan(50);
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      for (const property of Object.values(tool.inputSchema.properties ?? {})) {
        expect(property).toHaveProperty('description');
      }
    }
    const place = tools.find((t) => t.name === 'place_order')!;
    expect(Object.keys(place.inputSchema.properties!)).toEqual(['confirmation_id']);
    expect(place.inputSchema.required).toEqual(['confirmation_id']);
  });

  it('reports an unknown tool as a protocol error', async () => {
    const { client } = await h.newUser();
    await expect(client.callTool({ name: 'constructor' })).rejects.toThrow(/Unknown tool/);
  });
});

it('exposes a safe profile resource', async () => {
  const { client } = await h.newUser({ diet: 'jain', allergens: ['peanut'], city: 'Pune', budget: 500 });
  expect((await client.listResources()).resources.map((r) => r.uri)).toEqual(['haanji://profile']);
  const { contents } = await client.readResource({ uri: 'haanji://profile' });
  expect(JSON.parse((contents[0] as { text: string }).text)).toEqual({
    name: 'Eval User',
    city: 'Pune',
    address: '1 Test Street, Pune',
    diet: 'jain',
    allergens: ['peanut'],
    default_budget: 500,
  });
});

it('also works in process, without HTTP', async () => {
  const { user } = await h.newUser();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createHaanjiMcpServer({ commerce: h.commerce, user });
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientSide);
  const result = await client.callTool({ name: 'view_cart', arguments: {} });
  expect(result.structuredContent).toMatchObject({ ok: true, items: [], total: 0 });
  await client.close();
});

it('formats a refusal with the next step in terms of the tools', () => {
  const result = formatMcpError(new CommerceError('CART_RESTAURANT_CONFLICT', 'Two restaurants.'));
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toEqual({
    ok: false,
    error: {
      code: 'CART_RESTAURANT_CONFLICT',
      message: 'Two restaurants.',
      remediation: expect.stringContaining('clear_cart'),
    },
  });
});

import type { CommerceService } from '@haanji/commerce';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as demo from '@/app/api/auth/demo/route';
import * as me from '@/app/api/auth/me/route';
import * as profile from '@/app/api/auth/profile/route';
import * as signup from '@/app/api/auth/signup/route';
import * as token from '@/app/api/auth/tokens/[id]/route';
import * as tokens from '@/app/api/auth/tokens/route';
import * as cartItem from '@/app/api/cart/items/[dishId]/route';
import * as cartItems from '@/app/api/cart/items/route';
import * as preview from '@/app/api/cart/preview/route';
import * as menu from '@/app/api/catalog/restaurants/[id]/route';
import * as catalog from '@/app/api/catalog/restaurants/route';
import * as chat from '@/app/api/chat/route';
import * as evalToken from '@/app/api/eval/token/route';
import * as groupCheckout from '@/app/api/groups/[code]/checkout/route';
import * as groupItem from '@/app/api/groups/[code]/items/[itemId]/route';
import * as groupItems from '@/app/api/groups/[code]/items/route';
import * as groupJoin from '@/app/api/groups/[code]/join/route';
import * as group from '@/app/api/groups/[code]/route';
import * as groups from '@/app/api/groups/route';
import * as health from '@/app/api/health/route';
import * as orderCancel from '@/app/api/orders/[id]/cancel/route';
import * as orderStream from '@/app/api/orders/[id]/stream/route';
import * as order from '@/app/api/orders/[id]/route';
import * as orders from '@/app/api/orders/route';
import * as usual from '@/app/api/usual/route';
import * as mcp from '@/app/mcp/route';
import { Browser, useMemoryCommerce } from './helpers';

let commerce: CommerceService;
beforeAll(async () => {
  commerce = await useMemoryCommerce();
});

let ip = 0;
const freshIp = () => ({ 'x-forwarded-for': `10.0.0.${++ip}` });

async function signedIn(profileInput: Record<string, unknown> = {}): Promise<Browser> {
  const browser = new Browser();
  const { status } = await browser.call(signup.POST, {
    headers: freshIp(),
    body: {
      email: `${crypto.randomUUID()}@example.com`,
      password: 'correct horse',
      city: 'Bengaluru',
      address: '1 Test Street',
      diet: 'nonveg',
      ...profileInput,
    },
  });
  expect(status).toBe(201);
  return browser;
}

// R019 in Bengaluru: D0451 is veg at ₹286, D0454 is non-veg with peanut and soy.
const VEG = 'D0451';
const PEANUT = 'D0454';

describe('POST /api/eval/token', () => {
  const body = { diet: 'veg', allergens: ['peanut'], city: 'Pune' };

  it.each(['veg', 'jain', 'eggetarian', 'nonveg'])('accepts %s and returns only a token that works on /mcp', async (diet) => {
    const browser = new Browser();
    const made = await browser.call(evalToken.POST, {
      headers: freshIp(),
      body: { ...body, diet, budget: diet === 'jain' ? null : 300 },
    });
    expect(made.status).toBe(200);
    expect(Object.keys(made.body)).toEqual(['token']);
    expect(await commerce.auth.getUserByMcpToken(made.body.token)).toMatchObject({ diet, city: 'Pune' });

    const response = await mcp.POST(
      new Request('http://haanji.test/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${made.body.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
    );
    expect(((await response.json()) as { result: { tools: unknown[] } }).result.tools).toHaveLength(10);
  });

  it.each([
    [{ ...body, diet: 'vegan' }],
    [{ ...body, allergens: 'peanut' }],
    [{ diet: 'veg', city: 'Pune' }],
    [{ ...body, city: 'Paris' }],
    [{ ...body, budget: -1 }],
    ['{not json'],
  ])('refuses %j with 400', async (bad) => {
    const { status, body: reply } = await new Browser().call(evalToken.POST, { headers: freshIp(), body: bad });
    expect(status).toBe(400);
    expect(reply.error.code).toBe('VALIDATION_ERROR');
  });

  it('allows 120 requests a minute per IP, then answers 429 with Retry-After', async () => {
    const browser = new Browser();
    const headers = freshIp();
    for (let i = 0; i < 120; i++) {
      expect((await browser.call(evalToken.POST, { headers, body: {} })).status).toBe(400);
    }
    const { status, response } = await browser.call(evalToken.POST, { headers, body });
    expect(status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await browser.call(evalToken.POST, { headers: freshIp(), body })).status).toBe(200);
  });
});

describe('sessions', () => {
  it('sets a safe cookie and never returns credentials or tokens', async () => {
    const browser = new Browser();
    const { response, body } = await browser.call(signup.POST, {
      headers: freshIp(),
      body: { email: 'cookie@example.com', password: 'correct horse' },
    });
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^haanji_session=.+; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax$/);
    expect(JSON.stringify(body)).not.toMatch(/password|token|hj_sess/i);
    expect((await browser.call(me.GET)).body.user.email).toBe('cookie@example.com');
    expect((await new Browser().call(me.GET)).body.user).toBeNull();
  });

  it('refuses signed-out and cross-site changes', async () => {
    expect((await new Browser().call(cartItems.POST, { body: { dishId: VEG } })).status).toBe(401);
    const browser = await signedIn();
    const { status, body } = await browser.call(cartItems.POST, {
      body: { dishId: VEG },
      headers: { origin: 'https://evil.example' },
    });
    expect([status, body.error.code]).toEqual([403, 'CROSS_SITE_REQUEST']);
  });

  it('has no demo accounts when ALLOW_DEMO_MODE is false', async () => {
    vi.stubEnv('ALLOW_DEMO_MODE', 'false');
    const { status, body } = await new Browser().call(demo.POST, { headers: freshIp(), body: {} });
    vi.unstubAllEnvs();
    expect([status, body.error.code]).toEqual([403, 'DEMO_DISABLED']);
  });

  it('starts a demo account with a usual order that can be ordered again', async () => {
    const browser = new Browser();
    expect((await browser.call(demo.POST, { headers: freshIp(), body: {} })).body.user.isDemo).toBe(true);
    const { body } = await browser.call(usual.GET);
    expect(body.usual[0]).toMatchObject({ orderCount: 2, reorderable: true });
    const history = (await browser.call(orders.GET)).body.orders;
    expect(history.map((o: { status: string }) => o.status)).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']);
  });
});

describe('demo accounts', () => {
  it('are limited to 30 an hour for each address, counted in the database', async () => {
    const headers = freshIp();
    const key = `demo:ip:${headers['x-forwarded-for']}`;
    for (let i = 0; i < 30; i++) await commerce.rateLimits.take(key, 30, 60 * 60_000);
    const { status, body } = await new Browser().call(demo.POST, { headers, body: {} });
    expect([status, body.error.code]).toEqual([429, 'RATE_LIMITED']);
  });
});

describe('/mcp', () => {
  const post = (body: string, headers: Record<string, string> = {}) =>
    mcp.POST(
      new Request('http://haanji.test/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...freshIp(), ...headers },
        body,
      }),
    );
  const list = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

  it('refuses bodies over 64 KB with a JSON-RPC error that browsers can read', async () => {
    for (const response of [
      await post(`"${'x'.repeat(70_000)}"`),
      await post(list, { 'content-length': '70000' }),
    ]) {
      expect(response.status).toBe(413);
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(await response.json()).toMatchObject({ jsonrpc: '2.0', error: { code: -32000 }, id: null });
    }
  });

  it('allows 600 requests a minute for one token', async () => {
    const headers = { authorization: `Bearer ${crypto.randomUUID()}` };
    const statuses = new Set<number>();
    for (let i = 0; i < 600; i++) statuses.add((await post(list, headers)).status);
    expect([...statuses]).toEqual([401]);
    const refused = await post(list, headers);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await post(list)).status).toBe(401);
  });

  it('answers 503 in JSON-RPC, without details, when the database is down', async () => {
    const working = globalThis.__haanjiCommerce;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    globalThis.__haanjiCommerce = Promise.reject(new Error('connect postgres://admin:hunter2@db'));
    const response = await post(list);
    globalThis.__haanjiCommerce = working;
    log.mockRestore();
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ jsonrpc: '2.0', error: { code: -32603 }, id: null });
    expect(text).not.toMatch(/hunter2|postgres/);
  });
});

describe('cart and orders', () => {
  it('blocks unsafe dishes with the guard code', async () => {
    const browser = await signedIn({ allergens: ['peanut'] });
    const { status, body } = await browser.call(cartItems.POST, { body: { dishId: PEANUT } });
    expect([status, body.error.code]).toEqual([422, 'ALLERGEN_CONFLICT']);
  });

  it('previews, places once, streams and cancels, and hides the order from others', async () => {
    const browser = await signedIn();
    await browser.call(cartItems.POST, { body: { dishId: VEG } });
    const { confirmationId } = (await browser.call(preview.POST, { body: {} })).body.preview;

    const hijack = await browser.call(orders.POST, { body: { confirmationId, deliveryAddress: 'x' } });
    expect(hijack.status).toBe(400);
    const placed = await browser.call(orders.POST, { body: { confirmationId } });
    expect(placed.status).toBe(201);
    const params = { id: placed.body.order.orderId as string };
    const replay = await browser.call(orders.POST, { body: { confirmationId } });
    expect(replay.body.error.code).toBe('CONFIRMATION_ALREADY_USED');

    const stranger = await signedIn();
    expect((await stranger.call(orderStream.GET, { params })).status).toBe(404);
    expect((await stranger.call(orderCancel.POST, { params, body: {} })).status).toBe(404);

    const live = await browser.call(orderStream.GET, { params });
    expect(live.response.headers.get('content-type')).toContain('text/event-stream');
    const text = live.response.text();
    expect((await browser.call(orderCancel.POST, { params, body: {} })).body.order.status).toBe('CANCELLED');
    const events = [...(await text).matchAll(/^event: (.+)$/gm)].map((m) => m[1]);
    expect(events).toEqual(['status', 'status', 'end']);
  });

  it('asks twice above ₹2,000, and asks about the profile budget', async () => {
    const browser = await signedIn({ defaultBudget: 500 });
    await browser.call(cartItems.POST, { body: { dishId: VEG, quantity: 8 } });
    expect((await browser.call(preview.POST, { body: {} })).body.error.code).toBe('OVER_PROFILE_BUDGET');
    const first = await browser.call(preview.POST, { body: { acknowledgeOverBudget: true } });
    const second = await browser.call(orders.POST, {
      body: { confirmationId: first.body.preview.confirmationId },
    });
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('second_confirmation_required');
    const placed = await browser.call(orders.POST, { body: { confirmationId: second.body.confirmationId } });
    expect(placed.body.status).toBe('placed');
  });

  it('cancels a waiting confirmation when the address changes', async () => {
    const browser = await signedIn();
    await browser.call(cartItems.POST, { body: { dishId: VEG } });
    const { confirmationId } = (await browser.call(preview.POST, { body: {} })).body.preview;
    await browser.call(profile.PATCH, { method: 'PATCH', body: { address: '221B Baker Street' } });
    const { status, body } = await browser.call(orders.POST, { body: { confirmationId } });
    expect([status, body.error.code]).toEqual([409, 'CONFIRMATION_INVALID']);
  });
});

describe('group orders', () => {
  it("judges each friend by their own profile, hides their ids, and fills the host's cart", async () => {
    const host = await signedIn();
    const { code } = (await host.call(groups.POST, { body: { restaurantId: 'R019' } })).body;
    const params = { code: code as string };
    const friend = new Browser();
    expect((await friend.call(menu.GET, { params: { id: 'R019' }, query: `?group=${code}` })).status).toBe(401);

    const joined = await friend.call(groupJoin.POST, {
      params,
      body: { displayName: 'Asha', diet: 'veg', allergens: ['sesame'] },
    });
    expect(joined.status).toBe(201);
    const { dishes } = (await friend.call(menu.GET, { params: { id: 'R019' }, query: `?group=${code}` })).body;
    expect(dishes.find((d: { dishId: string }) => d.dishId === PEANUT).compatible).toBe(false);

    const refused = await friend.call(groupItems.POST, { params, body: { dishId: PEANUT } });
    expect(refused.body.error.code).toBe('DIET_CONFLICT');
    expect((await host.call(groupItems.POST, { params, body: { dishId: PEANUT } })).status).toBe(200);
    const added = await friend.call(groupItems.POST, { params, body: { dishId: VEG } });
    const item = added.body.group.items.find((i: { dishId: string }) => i.dishId === VEG);
    expect(item.warnings[0]).toMatch(/not listed \/ unverified/);

    // A passer-by sees the group but gets no id that would let them edit it.
    const passerBy = new Browser();
    const seen = (await passerBy.call(group.GET, { params })).body.group;
    expect(seen.you).toBeNull();
    expect(JSON.stringify(seen)).not.toContain(joined.body.participantId);
    const theft = await passerBy.call(groupItem.DELETE, {
      method: 'DELETE',
      params: { ...params, itemId: item.id },
      body: { participantId: item.participantId },
    });
    expect([theft.status, theft.body.error.code]).toEqual([403, 'GROUP_EDIT_FORBIDDEN']);
    const anonymous = await passerBy.call(groupItems.POST, { params, body: { dishId: VEG } });
    expect([anonymous.status, anonymous.body.error.code]).toEqual([401, 'NOT_IN_GROUP']);

    expect((await friend.call(groupCheckout.POST, { params, body: {} })).status).toBe(401);
    expect((await (await signedIn()).call(groupCheckout.POST, { params, body: {} })).status).toBe(403);
    const { body } = await host.call(groupCheckout.POST, { params, body: {} });
    expect(body.preview.confirmationId).toBeTruthy();
    expect(body.cart.items).toHaveLength(2);
  });
});

describe('group edit keys', () => {
  async function groupWithFriend() {
    const host = await signedIn();
    const { code } = (await host.call(groups.POST, { body: { restaurantId: 'R019' } })).body;
    const params = { code: code as string };
    const friend = new Browser();
    const { body } = await friend.call(groupJoin.POST, {
      params,
      body: { displayName: 'Asha', diet: 'nonveg', allergens: [] },
    });
    return { host, friend, params, key: body.participantId as string };
  }

  it('returns the key once and never again, and refuses the stored hash as a key', async () => {
    const { host, friend, params, key } = await groupWithFriend();
    const stored = (await commerce.groups.getGroupSession(params.code)).participants;
    expect(stored.every((p) => /^[0-9a-f]{64}$/.test(p.id))).toBe(true);
    for (const viewer of [host, friend]) {
      expect(JSON.stringify((await viewer.call(group.GET, { params })).body)).not.toContain(key);
    }
    // Clients without cookies send the key itself.
    const app = new Browser();
    const add = (participantId: string) =>
      app.call(groupItems.POST, { params, body: { dishId: VEG, participantId } });
    for (const wrong of [stored[1]!.id, crypto.randomUUID()]) {
      expect((await add(wrong)).body.error.code).toBe('GROUP_EDIT_FORBIDDEN');
    }
    const added = await add(key);
    expect(added.status).toBe(200);
    expect(added.body.group.items[0].participantId).toBe(added.body.group.you);
  });

  it('does not fall back to the cookie when a wrong key is sent', async () => {
    const { friend, params } = await groupWithFriend();
    const body = { dishId: VEG, participantId: 'wrong' };
    expect((await friend.call(groupItems.POST, { params, body })).status).toBe(403);
  });

  it('knows the host by session on a device without the cookie, and nobody else', async () => {
    const { host, params } = await groupWithFriend();
    host.cookies.delete(`haanji_group_${params.code}`);
    const added = await host.call(groupItems.POST, { params, body: { dishId: VEG } });
    expect(added.status).toBe(200);
    const stranger = await signedIn();
    expect((await stranger.call(groupItems.POST, { params, body: { dishId: VEG } })).status).toBe(401);
  });
});

describe('GET /api/health', () => {
  const FIELDS = ['status', 'dbMode', 'restaurantCount', 'dishCount', 'aiConfigured', 'aiProvider'];

  it('reports the dataset and the provider, but no key', async () => {
    vi.stubEnv('AI_PROVIDER', 'groq');
    vi.stubEnv('GROQ_API_KEY', 'gsk_top_secret');
    const { status, body } = await new Browser().call(health.GET);
    vi.unstubAllEnvs();
    expect(status).toBe(200);
    expect(body).toEqual({
      status: 'ok',
      dbMode: 'memory',
      restaurantCount: 120,
      dishCount: 3000,
      aiConfigured: true,
      aiProvider: 'groq',
    });
    expect(Object.keys(body)).toEqual(FIELDS);
  });

  it('answers 503 without details when the database is down', async () => {
    const working = globalThis.__haanjiCommerce;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    globalThis.__haanjiCommerce = Promise.reject(new Error('connect postgres://admin:hunter2@db'));
    const { status, body } = await new Browser().call(health.GET);
    globalThis.__haanjiCommerce = working;
    log.mockRestore();
    expect([status, body.status]).toEqual([503, 'error']);
    expect(JSON.stringify(body)).not.toMatch(/hunter2|postgres|stack/);
  });
});

describe('input validation', () => {
  it('refuses characters that Postgres cannot store with 400, wherever they are', async () => {
    const browser = await signedIn();
    const calls = [
      browser.call(order.GET, { params: { id: 'a\0b' } }),
      browser.call(group.GET, { params: { code: '\0' } }),
      browser.call(cartItems.POST, { body: { dishId: 'D\0' } }),
      browser.call(profile.PATCH, { method: 'PATCH', body: { allergens: ['\ud800'] } }),
      browser.call(catalog.GET, { query: '?query=%00' }),
      browser.call(catalog.GET, { query: '?group=%00' }),
    ];
    for (const { status, body } of await Promise.all(calls)) {
      expect([status, body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  it('refuses unknown fields, such as a misspelt spending limit', async () => {
    const browser = await signedIn();
    const { status, body } = await browser.call(cartItems.POST, { body: { dishId: VEG, maxTotl: 100 } });
    expect(status).toBe(400);
    expect(body.error.message).toContain('maxTotl');
    expect((await browser.call(preview.POST, { body: { deliveryAddress: 'x' } })).status).toBe(400);
  });

  it('refuses bodies over 64 KB, with or without a Content-Length', async () => {
    const body = JSON.stringify({ email: 'x'.repeat(70_000), password: 'y' });
    const plain = await new Browser().call(signup.POST, { headers: freshIp(), body });
    const declared = await new Browser().call(signup.POST, {
      headers: { ...freshIp(), 'content-length': '70000' },
      body: '{}',
    });
    for (const reply of [plain, declared]) {
      expect([reply.status, reply.body.error.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    }
  });
});

describe('isolation between users', () => {
  it("keeps one user's orders, cart and tokens from another", async () => {
    const [owner, other] = [await signedIn(), await signedIn()];
    await owner.call(cartItems.POST, { body: { dishId: VEG } });
    const { id } = (await owner.call(tokens.POST, { body: { label: 'mine' } })).body;
    const { confirmationId } = (await owner.call(preview.POST, { body: {} })).body.preview;

    expect((await other.call(tokens.GET)).body.tokens).toEqual([]);
    expect((await other.call(token.DELETE, { method: 'DELETE', params: { id } })).status).toBe(404);
    const change = { method: 'PATCH', params: { dishId: VEG }, body: { quantity: 0 } };
    expect((await other.call(cartItem.PATCH, change)).status).toBe(404);
    // With the same cart, so that only the user differs.
    await other.call(cartItems.POST, { body: { dishId: VEG } });
    const stolen = await other.call(orders.POST, { body: { confirmationId } });
    expect(stolen.status).toBe(409);
    expect((await other.call(orders.GET)).body.orders).toEqual([]);

    const placed = await owner.call(orders.POST, { body: { confirmationId } });
    expect(placed.status).toBe(201);
    const params = { id: placed.body.order.orderId as string };
    expect((await other.call(order.GET, { params })).status).toBe(404);
  });
});

describe('POST /api/chat without an API key', () => {
  it('explains what to set', async () => {
    for (const key of Object.keys(process.env)) {
      if (/^AI_PROVIDER$|_API_KEY$/.test(key)) delete process.env[key];
    }
    const browser = await signedIn();
    const { response } = await browser.call(chat.POST, { body: { message: 'kuch teekha' } });
    const text = await response.text();
    expect(text).toContain('AI_NOT_CONFIGURED');
    expect(text).toContain('GROQ_API_KEY');
    expect((await browser.call(chat.GET)).body.messages).toEqual([]);
  });
});

import type { CommerceService } from '@haanji/commerce';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as demo from '@/app/api/auth/demo/route';
import * as me from '@/app/api/auth/me/route';
import * as profile from '@/app/api/auth/profile/route';
import * as signup from '@/app/api/auth/signup/route';
import * as cartItems from '@/app/api/cart/items/route';
import * as preview from '@/app/api/cart/preview/route';
import * as menu from '@/app/api/catalog/restaurants/[id]/route';
import * as chat from '@/app/api/chat/route';
import * as evalToken from '@/app/api/eval/token/route';
import * as groupCheckout from '@/app/api/groups/[code]/checkout/route';
import * as groupItem from '@/app/api/groups/[code]/items/[itemId]/route';
import * as groupItems from '@/app/api/groups/[code]/items/route';
import * as groupJoin from '@/app/api/groups/[code]/join/route';
import * as group from '@/app/api/groups/[code]/route';
import * as groups from '@/app/api/groups/route';
import * as orderCancel from '@/app/api/orders/[id]/cancel/route';
import * as orderStream from '@/app/api/orders/[id]/stream/route';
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
      query: `?participantId=${item.participantId}`,
    });
    expect(theft.status).toBe(404);

    expect((await friend.call(groupCheckout.POST, { params, body: {} })).status).toBe(401);
    expect((await (await signedIn()).call(groupCheckout.POST, { params, body: {} })).status).toBe(403);
    const { body } = await host.call(groupCheckout.POST, { params, body: {} });
    expect(body.preview.confirmationId).toBeTruthy();
    expect(body.cart.items).toHaveLength(2);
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

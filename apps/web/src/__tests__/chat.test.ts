import type { AgentModel } from '@haanji/agent';
import type { CommerceService, User } from '@haanji/commerce';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as chat from '@/app/api/chat/route';
import {
  acquireRunLease,
  clearConversation,
  getConversation,
  releaseRunLease,
  trimHistory,
  type ModelMessages,
} from '@/lib/chat-store';
import { runChatTurn, type ChatEvent } from '@/lib/chat-turn';
import { dailyChatCap } from '@/lib/rate-limit';
import { SESSION_COOKIE } from '@/lib/session';
import { Browser, useMemoryCommerce, type Json } from './helpers';

let commerce: CommerceService;
let user: User;
beforeAll(async () => {
  commerce = await useMemoryCommerce();
  ({ user } = await commerce.auth.createEvalUserAndToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }));
});

type Call = { name: string; args?: (results: Json[]) => object };
type Part = Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;

/** One entry per model step: some text, or one tool call. */
function scripted(steps: (string | Call)[], provider = 'mock'): AgentModel {
  let next = 0;
  return new MockLanguageModelV4({
    provider,
    doStream: async ({ prompt }) => {
      const step = steps[next++]!;
      const results = prompt.flatMap((m) =>
        m.role === 'tool'
          ? m.content.flatMap((p) => (p.type === 'tool-result' && p.output.type === 'json' ? [p.output.value] : []))
          : [],
      );
      const said: Part[] =
        typeof step === 'string'
          ? [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: step },
              { type: 'text-end', id: 't' },
            ]
          : [
              {
                type: 'tool-call',
                toolCallId: crypto.randomUUID(),
                toolName: step.name,
                input: JSON.stringify(step.args?.(results) ?? {}),
              },
            ];
      const chunks: Part[] = [
        { type: 'stream-start', warnings: [] },
        ...said,
        {
          type: 'finish',
          finishReason: { unified: typeof step === 'string' ? 'stop' : 'tool-calls', raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
        },
      ];
      return { stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
}

async function say(
  message: string,
  steps: (string | Call)[],
  options: { model?: AgentModel; fallbackModel?: AgentModel; deadline?: AbortSignal } = {},
): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  const turn = runChatTurn({
    commerce,
    user,
    conversation: (await acquireRunLease(commerce, user.id))!,
    message,
    model: scripted(steps),
    signal: new AbortController().signal,
    ...options,
  });
  for await (const event of turn) events.push(event);
  return events;
}
const add: Call = { name: 'add_to_cart', args: () => ({ dish_id: 'D0451' }) };
const preview: Call = { name: 'preview_order' };
const place: Call = {
  name: 'place_order',
  args: (results) => ({ confirmation_id: results.findLast((r) => r.confirmation_id).confirmation_id }),
};
const codes = (events: ChatEvent[]) => events.flatMap((e) => (e.type === 'guard_block' ? [e.code] : []));
const types = (events: ChatEvent[]) => new Set(events.map((e) => e.type));

describe('runChatTurn', () => {
  it('places only after the user replies, using history kept on the server', async () => {
    const first = await say('noodles', [add, preview, place, 'Haan ji?']);
    expect(codes(first)).toEqual(['CONFIRMATION_NEEDS_USER_REPLY']);
    expect(types(first)).toContain('preview_ready');
    expect(await commerce.listOrders(user)).toHaveLength(0);

    const second = await say('haan ji', [place, 'Done']);
    expect(types(second)).toContain('order_placed');
    const { display, lastOrderId } = await getConversation(commerce, user.id);
    expect(lastOrderId).toMatch(/^ORD-/);
    expect(display.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(display[1]!.trace.map((t) => t.outcome)).toEqual(['allowed', 'allowed', 'blocked']);
  });

  it('refuses an earlier confirmation once the conversation is gone', async () => {
    await say('again', [add, preview, 'Haan ji?']);
    const id = JSON.stringify((await getConversation(commerce, user.id)).model).match(/"confirmation_id":"([^"]+)"/g)!.at(-1)!;
    await clearConversation(commerce, user.id);
    const confirmation_id = JSON.parse(`{${id}}`).confirmation_id as string;
    const events = await say('haan ji', [{ name: 'place_order', args: () => ({ confirmation_id }) }, 'Sorry']);
    expect(types(events)).not.toContain('order_placed');
    await commerce.clearCart(user);
  });

  it('shows a blocked dish with its guard code', async () => {
    const events = await say('kung pao', [{ name: 'add_to_cart', args: () => ({ dish_id: 'D0454' }) }, 'Nahi ji']);
    expect(codes(events)[0]).toMatch(/_CONFLICT$/);
  });

  it('keeps the conversation usable after a failed turn', async () => {
    const events = await say('hello', []);
    expect(events.at(-1)?.type).toBe('error');
    expect((await getConversation(commerce, user.id)).display.at(-1)?.error?.code).toBe('MODEL_ERROR');
    expect((await say('hello again', ['Haan ji?'])).at(-1)?.type).toBe('done');
  });
});

describe('model failover', () => {
  const limited = () =>
    new MockLanguageModelV4({
      provider: 'google.generative-ai',
      doStream: async () => {
        throw Object.assign(new Error('RESOURCE_EXHAUSTED for key AIza-secret'), { statusCode: 429 });
      },
    });

  it('tells the browser once, without provider text, and keeps the badge in the history', async () => {
    const events = await say('hello', [], {
      model: limited(),
      fallbackModel: scripted(['Haan ji?'], 'groq.chat'),
    });
    expect(events[0]).toEqual({ type: 'model_failover', from: 'gemini', to: 'groq', reason: 'rate_limited' });
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      result: { text: 'Haan ji?', provider: 'groq', failoverFrom: 'gemini' },
    });
    expect(JSON.stringify(events)).not.toContain('AIza');
    const last = async () => (await getConversation(commerce, user.id)).display.at(-1)!;
    expect((await last()).failover).toEqual({ from: 'gemini', to: 'groq' });

    const next = await say('hello again', [], {
      model: scripted(['Ji?'], 'google.generative-ai'),
      fallbackModel: scripted([], 'groq.chat'),
    });
    expect(types(next)).not.toContain('model_failover');
    expect(await last()).not.toHaveProperty('failover');
  });
});

describe('a turn that runs out of time', () => {
  it('stops, says so, and saves what it had', async () => {
    const hangs = new MockLanguageModelV4({
      doStream: ({ abortSignal }) =>
        new Promise((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason));
        }),
    });
    const events = await say('biryani', [], { model: hangs, deadline: AbortSignal.timeout(50) });
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'TIMED_OUT' });
    const { display } = await getConversation(commerce, user.id);
    expect(display.at(-2)?.text).toBe('biryani');
    expect(display.at(-1)?.error?.code).toBe('TIMED_OUT');
    // The lease is free again.
    expect((await say('hello', ['Haan ji?'])).at(-1)?.type).toBe('done');
  });
});

describe('POST /api/chat', () => {
  afterEach(() => vi.unstubAllEnvs());

  async function chatter(): Promise<{ browser: Browser; id: string }> {
    const { user: owner, sessionToken } = await commerce.auth.signup({
      email: `${crypto.randomUUID()}@example.com`,
      password: 'correct horse',
    });
    const browser = new Browser();
    browser.cookies.set(SESSION_COOKIE, sessionToken);
    return { browser, id: owner.id };
  }
  const send = (browser: Browser, ip = crypto.randomUUID()) =>
    browser.call(chat.POST, { body: { message: 'hi' }, headers: { 'x-forwarded-for': ip } });
  const withKey = () => {
    vi.stubEnv('AI_PROVIDER', 'groq');
    vi.stubEnv('GROQ_API_KEY', 'gsk_test');
  };
  const withoutKey = () => {
    for (const name of ['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY']) {
      vi.stubEnv(name, '');
    }
  };

  it('fails over from the environment, and names the backup but no key', async () => {
    withKey();
    vi.stubEnv('AI_PROVIDER', 'gemini');
    vi.stubEnv('GEMINI_API_KEY', 'AIza_test');
    const groq = [
      { choices: [{ index: 0, delta: { role: 'assistant', content: 'Haan ji?' } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ];
    const hosts: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL | Request) => {
      const { host } = new URL(url instanceof Request ? url.url : url);
      hosts.push(host);
      return host === 'api.groq.com'
        ? new Response([...groq.map((c) => JSON.stringify(c)), '[DONE]'].map((d) => `data: ${d}\n\n`).join(''), {
            headers: { 'content-type': 'text/event-stream' },
          })
        : Response.json(
            { error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } },
            { status: 429, headers: { 'retry-after-ms': '1' } },
          );
    });
    try {
      const { browser } = await chatter();
      const { ai } = (await browser.call(chat.GET)).body;
      expect(ai).toMatchObject({ provider: 'gemini', fallbackProvider: 'groq' });
      expect(JSON.stringify(ai)).not.toMatch(/AIza|gsk_/);

      const request = new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${SESSION_COOKIE}=${browser.cookies.get(SESSION_COOKIE)}`,
        },
        body: JSON.stringify({ message: 'hi' }),
      });
      const stream = await (await chat.POST(request, { params: Promise.resolve({}) } as never)).text();
      expect(stream).toContain('event: model_failover');
      expect(stream).toContain('Haan ji?');
      expect(stream).toContain('event: done');
      expect(hosts).toEqual([...Array(3).fill('generativelanguage.googleapis.com'), 'api.groq.com']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('answers 409 while another instance is replying', async () => {
    withKey();
    const { browser, id } = await chatter();
    const running = (await acquireRunLease(commerce, id))!;
    expect((await send(browser)).body.error.code).toBe('CHAT_BUSY');
    await releaseRunLease(commerce, running);
  });

  it('stops at the daily cap without calling a model, and leaves the chat usable', async () => {
    withKey();
    vi.stubEnv('DAILY_CHAT_CAP', '0');
    const { browser, id } = await chatter();
    const { status, body, response } = await send(browser);
    expect([status, body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(body.error.message).toContain('limit for today');
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await acquireRunLease(commerce, id)).not.toBeNull();
  });

  it('limits an address across accounts', async () => {
    withoutKey();
    const ip = crypto.randomUUID();
    const accounts = await Promise.all([chatter(), chatter(), chatter()]);
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) {
      const { status, response } = await send(accounts[i % 3]!.browser, ip);
      statuses.push(status);
      await response.body?.cancel().catch(() => {});
    }
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses[60]).toBe(429);
    expect((await send(accounts[0]!.browser)).status).toBe(200);
  });

  it('reads DAILY_CHAT_CAP, and falls back to 500', () => {
    expect(dailyChatCap({ DAILY_CHAT_CAP: ' 40 ' })).toBe(40);
    for (const bad of [undefined, '', '-1', 'lots', '1.5']) expect(dailyChatCap({ DAILY_CHAT_CAP: bad })).toBe(500);
  });
});

describe('trimHistory', () => {
  const turn = (n: number, size = 1): ModelMessages => [
    { role: 'user', content: `u${n}` } as never,
    { role: 'assistant', content: 'x'.repeat(size) },
  ];
  it('drops whole turns from the front, by count and by size, but never the last', () => {
    const many = trimHistory(Array.from({ length: 40 }, (_, i) => turn(i)).flat());
    expect(many).toHaveLength(60);
    expect(many[0]).toMatchObject({ content: 'u10' });
    expect(trimHistory([...turn(1, 150_000), ...turn(2, 150_000)])).toHaveLength(2);
    expect(trimHistory(turn(1, 300_000))).toHaveLength(2);
  });
});

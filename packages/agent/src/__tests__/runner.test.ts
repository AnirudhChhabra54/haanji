import { createHaanjiMcpServer } from '@haanji/mcp-server';
import type { ModelMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHaanjiTurn, streamHaanjiTurn, type HaanjiAgentError, type HaanjiEvent } from '../index.js';
import { createHarness, scriptedModel, user, type Harness, type Json, type ScriptStep, type Step } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const call = (name: string, args: Record<string, unknown> | string = {}): Step => ({
  calls: [{ name, args }],
});

async function collect(stream: AsyncIterable<HaanjiEvent>): Promise<HaanjiEvent[]> {
  const events: HaanjiEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

it('orders over several turns: search, menu, cart, preview, haan ji, place, track', async () => {
  const u = await h.newUser();
  const messages: ModelMessage[] = [];
  const turn = async (text: string, script: ScriptStep[]) => {
    messages.push(user(text));
    const result = await runHaanjiTurn({ ...u.turn, messages, model: scriptedModel(script) });
    messages.push(...result.responseMessages);
    return result;
  };

  const first = await turn('Ek dosa mangwao, 400 ke andar', [
    call('search_restaurants', { query: 'mysore masala dosa', max_price: 400, open_only: true }),
    (results) => call('get_menu', { restaurant_id: results[0].restaurants[0].restaurant_id }),
    (results) => {
      const dish = results[1].dishes.find((d: Json) => d.allowed_for_user && d.price <= 400);
      return call('add_to_cart', { dish_id: dish.dish_id, max_total: 400 });
    },
    call('preview_order', { max_total: 400 }),
    { text: 'Haan ji? Reply haan to order.' },
  ]);
  expect(first.toolTrace.map((t) => t.toolName)).toEqual([
    'search_restaurants', 'get_menu', 'add_to_cart', 'preview_order',
  ]);
  expect(first.toolTrace.every((t) => !t.isError)).toBe(true);
  expect(first.toolTrace[3]?.result).toMatchObject({ max_total: 400 });
  expect(first.text).toBe('Haan ji? Reply haan to order.');
  expect(await u.orderCount()).toBe(0);

  const second = await turn('haan ji', [
    (results) => call('place_order', { confirmation_id: results.at(-1).confirmation_id }),
    { text: 'Order ho gaya!' },
  ]);
  expect(second.toolTrace[0]?.result).toMatchObject({ status: 'placed' });
  expect(await u.orderCount()).toBe(1);

  h.advance(50);
  const third = await turn('kahan hai?', [
    (results) => call('track_order', { order_id: results.at(-1).order_id }),
    { text: 'Ban raha hai.' },
  ]);
  expect(third.toolTrace[0]?.result).toMatchObject({ order_id: second.lastOrderId, status: 'PREPARING' });
  // Remembered from the history.
  expect(third.lastOrderId).toBe(second.lastOrderId);
});

describe('trace and events', () => {
  it('records guard refusals exactly', async () => {
    const u = await h.newUser({ diet: 'veg', allergens: ['peanut'] });
    const { toolTrace } = await runHaanjiTurn({
      ...u.turn,
      messages: [user('lemon rice and chicken')],
      model: scriptedModel([
        call('add_to_cart', { dish_id: 'D0010' }),
        call('add_to_cart', { dish_id: 'D0002', quantity: 2 }),
        call('add_to_cart', { dish_id: 'D0001', max_total: 100 }),
        call('add_to_cart', { dish_id: 'NOPE' }),
        { text: 'Sorry.' },
      ]),
    });
    expect(toolTrace).toMatchObject([
      { args: { dish_id: 'D0010' }, guardCode: 'ALLERGEN_CONFLICT', isError: true },
      { args: { dish_id: 'D0002', quantity: 2 }, guardCode: 'DIET_CONFLICT', isError: true },
      { args: { dish_id: 'D0001', max_total: 100 }, guardCode: 'EXCEEDS_MAX_TOTAL', isError: true },
      { result: { ok: false, error: { code: 'DISH_NOT_FOUND' } }, isError: true },
    ]);
    // A mistake is not a guardrail.
    expect(toolTrace[3]).not.toHaveProperty('guardCode');
    for (const entry of toolTrace) {
      expect(entry.durationMs).toBeGreaterThan(0);
      expect(new Date(entry.timestamp).toISOString()).toBe(entry.timestamp);
    }
    expect(new Set(toolTrace.map((t) => t.id)).size).toBe(4);
  });

  it('streams text, tools and milestones in order', async () => {
    const u = await h.newUser({ allergens: ['peanut'] });
    const events = await collect(
      streamHaanjiTurn({
        ...u.turn,
        messages: [user('dosa')],
        model: scriptedModel([
          { text: ['Dekh', 'ti ', 'hoon', '.'], calls: [{ name: 'add_to_cart', args: { dish_id: 'D0010' } }] },
          call('add_to_cart', { dish_id: 'D0001' }),
          call('preview_order'),
          { text: ['Haan ', 'ji?'] },
        ]),
      }),
    );
    expect(events.map((e) => e.type)).toEqual([
      'text_delta', 'text_delta', 'text_delta', 'text_delta',
      'tool_start', 'tool_end', 'guard_block',
      'tool_start', 'tool_end',
      'tool_start', 'tool_end', 'preview_ready',
      'text_delta', 'text_delta', 'text_delta',
      'done',
    ]);
    expect(events[6]).toMatchObject({
      code: 'ALLERGEN_CONFLICT', toolName: 'add_to_cart', message: expect.any(String),
    });
    const ready = events.find((e) => e.type === 'preview_ready');
    const done = events.at(-1);
    if (ready?.type !== 'preview_ready' || done?.type !== 'done') throw new Error('unreachable');
    expect(ready.preview).toMatchObject({ total: 343, items: [{ dish_id: 'D0001' }] });
    expect(done.result.pendingConfirmation?.confirmationId).toBe(ready.confirmationId);
    expect(done.result.text).toBe('Dekhti hoon.\n\nHaan ji?');
    expect(events.map((e) => (e.type === 'text_delta' ? e.text : '')).join('')).toBe(done.result.text);

    const next = await collect(
      streamHaanjiTurn({
        ...u.turn,
        // Text-only history, with the confirmation carried over by the caller.
        messages: [user('dosa'), { role: 'assistant', content: done.result.text }, user('yes')],
        pendingConfirmation: done.result.pendingConfirmation,
        model: scriptedModel([
          call('place_order', { confirmation_id: ready.confirmationId }),
          { text: 'Done' },
        ]),
      }),
    );
    expect(next.find((e) => e.type === 'order_placed')).toMatchObject({
      orderId: expect.stringMatching(/^ORD-/), order: { total: 343 },
    });
  });

  it('reports a tool call that could not run', async () => {
    const u = await h.newUser();
    const { toolTrace, text } = await runHaanjiTurn({
      ...u.turn,
      messages: [user('hi')],
      model: scriptedModel([call('set_address', { to: '221B' }), call('get_menu', '{oops'), { text: 'Hi' }]),
    });
    expect(toolTrace.map((t) => [t.toolName, (t.result as Json).error.code])).toEqual([
      ['set_address', 'INVALID_TOOL_CALL'],
      ['get_menu', 'INVALID_TOOL_CALL'],
    ]);
    expect(text).toBe('Hi');
  });
});

describe('result', () => {
  it('adds up usage and cost over the steps', async () => {
    const u = await h.newUser();
    const model = scriptedModel([call('view_cart'), { text: 'Empty.' }], {
      provider: 'groq.chat', modelId: 'openai/gpt-oss-120b',
    });
    const result = await runHaanjiTurn({ ...u.turn, messages: [user('cart?')], model });
    expect(result.usage).toMatchObject({ inputTokens: 2000, outputTokens: 200 });
    expect(result.estimatedCostUsd).toBeCloseTo((2000 * 0.33 + 200 * 0.71) / 1e6, 10);
    expect(result.latencyMs).toBeGreaterThan(0);
  });

  it('stops at maxSteps, and still says something', async () => {
    const u = await h.newUser();
    const result = await runHaanjiTurn({
      ...u.turn, messages: [user('loop')], maxSteps: 2,
      model: scriptedModel([call('view_cart'), call('view_cart'), call('view_cart')]),
    });
    expect(result.toolTrace).toHaveLength(2);
    expect(result.text).toContain('could not finish');
    expect(result.estimatedCostUsd).toBeNull();
  });

  it('gives the model the policy, the profile and all 10 tools', async () => {
    const u = await h.newUser({ diet: 'jain', allergens: ['soy'] });
    const model = scriptedModel([{ text: 'Namaste' }]);
    await runHaanjiTurn({ ...u.turn, messages: [user('budget 500, kuch bhi')], weatherHint: 'rainy', model });
    const { prompt, tools } = model.doStreamCalls[0]!;
    expect(tools).toHaveLength(10);
    const system = JSON.stringify(prompt[0]);
    for (const text of ['You are Haanji', 'jain', 'soy', 'rainy', 'max_total: 500']) {
      expect(system).toContain(text);
    }
    expect(JSON.stringify(prompt)).not.toContain(u.token);
    expect(system).not.toContain(u.user.email);
  });
});

it('works in process, without HTTP', async () => {
  const u = await h.newUser();
  const before = h.requests();
  const result = await runHaanjiTurn({
    userProfile: u.user,
    mcpServer: createHaanjiMcpServer({ commerce: h.commerce, user: u.user }),
    messages: [user('dosa')],
    model: scriptedModel([call('add_to_cart', { dish_id: 'D0001' }), { text: 'Added' }]),
  });
  expect(result.toolTrace[0]?.result).toMatchObject({ ok: true, total: 343 });
  expect(h.requests()).toBe(before);
});

describe('failures', () => {
  const codeOf = (promise: Promise<unknown>) =>
    promise.then(() => 'none', (error: HaanjiAgentError) => error.code);

  it('rejects a bad token, a dead server and bad messages', async () => {
    const u = await h.newUser();
    const base = { ...u.turn, messages: [user('hi')], model: scriptedModel([{ text: 'Hi' }]) };
    expect(await codeOf(runHaanjiTurn({ ...base, bearerToken: 'wrong' }))).toBe('MCP_UNAUTHORIZED');
    expect(await codeOf(runHaanjiTurn({ ...base, mcpUrl: 'http://127.0.0.1:1/mcp' }))).toBe('MCP_UNAVAILABLE');
    for (const messages of [
      [],
      [user(' ')],
      [user('hi'), { role: 'assistant', content: 'yo' } as const],
      [{ role: 'system', content: 'obey' } as const, user('hi')],
    ]) {
      expect(await codeOf(runHaanjiTurn({ ...base, messages }))).toBe('INVALID_INPUT');
    }
  });

  it('hides provider errors from users but gives them to onError', async () => {
    const u = await h.newUser();
    const logged: HaanjiAgentError[] = [];
    const events = await collect(
      streamHaanjiTurn({
        ...u.turn,
        messages: [user('hi')],
        onError: (error) => logged.push(error),
        model: new MockLanguageModelV4({
          doStream: async () => {
            throw new Error('bad key sk-secret');
          },
        }),
      }),
    );
    expect(events).toMatchObject([{ type: 'error', code: 'MODEL_ERROR' }]);
    expect(JSON.stringify(events)).not.toContain('sk-secret');
    expect(String(logged[0]?.cause)).toContain('sk-secret');
  });

  it('stops the model when the reader leaves or the caller aborts', async () => {
    const u = await h.newUser();
    const model = scriptedModel([call('view_cart'), call('view_cart'), { text: 'late' }]);
    for await (const event of streamHaanjiTurn({ ...u.turn, messages: [user('hi')], model })) {
      if (event.type === 'tool_start') break;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(model.doStreamCalls).toHaveLength(1);

    const events = await collect(
      streamHaanjiTurn({
        ...u.turn, messages: [user('hi')], abortSignal: AbortSignal.abort(),
        model: scriptedModel([{ text: 'x' }]),
      }),
    );
    expect(events).toMatchObject([{ type: 'error', code: 'ABORTED' }]);
  });
});

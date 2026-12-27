import { APICallError, type ModelMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HaanjiAgentError,
  createAgentModelChain,
  estimateCostUsd,
  isFailoverError,
  providerOf,
  resolveFallbackConfig,
  runHaanjiTurn,
  type HaanjiEvent,
  type HaanjiTurnOptions,
} from '../index.js';
import { createHarness, scriptedModel, user, type Harness, type ScriptStep } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const GEMINI = { provider: 'google.generative-ai', modelId: 'gemini-3.5-flash-lite' };
const GROQ = { provider: 'groq.chat', modelId: 'openai/gpt-oss-120b' };

/** As the providers throw it. The header keeps the SDK's retries from waiting for seconds. */
const httpError = (statusCode: number, message = 'Provider error') =>
  new APICallError({
    message,
    statusCode,
    url: 'https://provider.example',
    requestBodyValues: {},
    responseHeaders: { 'retry-after-ms': '1' },
  });

/** Gemini that fails with `error` once `script` has run out. */
function failingGemini(error: unknown, script: ScriptStep[] = []) {
  const working = scriptedModel(script);
  let step = 0;
  return new MockLanguageModelV4({
    ...GEMINI,
    doStream: async (options) => {
      if (step++ < script.length) return working.doStream(options);
      throw error;
    },
  });
}

/** Gemini whose stream opens, sends `parts`, and then reports an error inside the stream. */
type Stream = Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'];
type Part = Stream extends ReadableStream<infer P> ? P : never;
const breakingGemini = (parts: Part[], error: unknown) =>
  new MockLanguageModelV4({
    ...GEMINI,
    doStream: async () => ({
      stream: new ReadableStream<Part>({
        start(controller) {
          for (const part of [...parts, { type: 'error', error } as const]) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  });

async function run(options: HaanjiTurnOptions) {
  const events: HaanjiEvent[] = [];
  const outcome = await runHaanjiTurn({ ...options, onEvent: (event) => events.push(event) }).then(
    (result) => ({ result, error: undefined }),
    (error: HaanjiAgentError) => ({ result: undefined, error }),
  );
  return { ...outcome, events, types: events.map((e) => e.type) };
}

const TOKENS = { inputTokens: 1000, outputTokens: 100 };
const addDosa = { calls: [{ name: 'add_to_cart', args: { dish_id: 'D0001' } }] };

describe('failover in a turn', () => {
  it('does not touch the backup while the primary works', async () => {
    const u = await h.newUser();
    const backup = scriptedModel([{ text: 'backup' }], GROQ);
    const { result, types } = await run({
      ...u.turn,
      messages: [user('hi')],
      model: scriptedModel([{ text: 'Haan ji?' }], GEMINI),
      fallbackModel: backup,
    });
    expect(result).toMatchObject({ text: 'Haan ji?', provider: 'gemini', modelId: GEMINI.modelId });
    expect(result).not.toHaveProperty('failoverFrom');
    expect(result!.estimatedCostUsd).toBeCloseTo(estimateCostUsd('gemini', GEMINI.modelId, TOKENS)!, 10);
    expect(types).not.toContain('model_failover');
    expect(backup.doStreamCalls).toHaveLength(0);
  });

  it('finishes the whole turn on the backup, at its price, and starts the next on the primary', async () => {
    const u = await h.newUser();
    const messages: ModelMessage[] = [user('ek dosa')];
    const primary = failingGemini(httpError(429, 'RESOURCE_EXHAUSTED for key AIza-secret'));
    const backup = scriptedModel([addDosa, { text: 'Added.' }], GROQ);
    const first = await run({ ...u.turn, messages, model: primary, fallbackModel: backup });

    expect(first.types).toEqual(['model_failover', 'tool_start', 'tool_end', 'text_delta', 'done']);
    expect(first.events[0]).toEqual({
      type: 'model_failover', from: 'gemini', to: 'groq', reason: 'rate_limited',
    });
    expect(JSON.stringify(first.events)).not.toContain('AIza');
    expect(first.result).toMatchObject({
      text: 'Added.', provider: 'groq', modelId: GROQ.modelId, failoverFrom: 'gemini',
    });
    expect(first.result!.estimatedCostUsd).toBeCloseTo(2 * estimateCostUsd('groq', GROQ.modelId, TOKENS)!, 10);
    // One call and two retries, then never again in this turn.
    expect(primary.doStreamCalls).toHaveLength(3);
    expect(backup.doStreamCalls).toHaveLength(2);
    expect(backup.doStreamCalls[0]?.maxOutputTokens).toBe(1024);
    expect((await h.commerce.viewCart(u.user)).items).toMatchObject([{ dishId: 'D0001', quantity: 1 }]);

    messages.push(...first.result!.responseMessages, user('thanks'));
    const idle = scriptedModel([], GROQ);
    const next = await run({
      ...u.turn, messages, model: scriptedModel([{ text: 'Ji!' }], GEMINI), fallbackModel: idle,
    });
    expect(next.result).toMatchObject({ text: 'Ji!', provider: 'gemini' });
    expect(next.result).not.toHaveProperty('failoverFrom');
    expect(idle.doStreamCalls).toHaveLength(0);
  });

  it('also switches when the stream opens and then fails with nothing said', async () => {
    const u = await h.newUser();
    const { result, events } = await run({
      ...u.turn,
      messages: [user('hi')],
      model: breakingGemini([{ type: 'stream-start', warnings: [] }], httpError(503)),
      fallbackModel: scriptedModel([{ text: 'Ji?' }], GROQ),
    });
    expect(events[0]).toMatchObject({ type: 'model_failover', reason: 'overloaded' });
    expect(result).toMatchObject({ text: 'Ji?', failoverFrom: 'gemini' });
  });

  it('never switches after text', async () => {
    const u = await h.newUser();
    const backup = scriptedModel([{ text: 'backup' }], GROQ);
    const { error, types } = await run({
      ...u.turn,
      messages: [user('hi')],
      model: breakingGemini(
        [
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'Dekh' },
        ],
        httpError(429),
      ),
      fallbackModel: backup,
    });
    expect(error?.code).toBe('MODEL_ERROR');
    expect(types).toEqual(['text_delta', 'error']);
    expect(backup.doStreamCalls).toHaveLength(0);
  });

  it('never switches after a tool, so the tool runs once', async () => {
    const u = await h.newUser();
    const backup = scriptedModel([addDosa, { text: 'backup' }], GROQ);
    const { error, types } = await run({
      ...u.turn,
      messages: [user('ek dosa')],
      model: failingGemini(httpError(429), [addDosa]),
      fallbackModel: backup,
    });
    expect(error?.code).toBe('MODEL_ERROR');
    expect(types).toEqual(['tool_start', 'tool_end', 'error']);
    expect(backup.doStreamCalls).toHaveLength(0);
    expect((await h.commerce.viewCart(u.user)).items).toMatchObject([{ dishId: 'D0001', quantity: 1 }]);
  });

  it('does not switch for a bad key, a bad message or a stopped turn', async () => {
    const u = await h.newUser();
    const backup = scriptedModel([{ text: 'backup' }], GROQ);
    const base = { ...u.turn, messages: [user('hi')], fallbackModel: backup };
    const limited = failingGemini(httpError(429));

    const badKey = await run({ ...base, model: failingGemini(httpError(401)) });
    expect(badKey.error?.code).toBe('MODEL_ERROR');
    const badInput = await run({ ...base, messages: [user(' ')], model: limited });
    expect(badInput.error?.code).toBe('INVALID_INPUT');

    const stop = new AbortController();
    const stopped = await run({
      ...base,
      abortSignal: stop.signal,
      model: new MockLanguageModelV4({
        ...GEMINI,
        doStream: async () => {
          stop.abort();
          throw httpError(429);
        },
      }),
    });
    expect(stopped.error?.code).toBe('ABORTED');
    expect(backup.doStreamCalls).toHaveLength(0);
  });

  it('reports the failure when the backup fails too', async () => {
    const u = await h.newUser();
    const { error, types } = await run({
      ...u.turn,
      messages: [user('hi')],
      model: failingGemini(httpError(429)),
      fallbackModel: failingGemini(httpError(503)),
    });
    expect(error?.code).toBe('MODEL_ERROR');
    expect(types).toEqual(['model_failover', 'error']);
  });
});

describe('isFailoverError', () => {
  const wrapped = (cause: unknown) => new HaanjiAgentError('MODEL_ERROR', 'Trouble.', { cause });

  it.each([
    ...[429, 502, 503, 504].map((status) => httpError(status)),
    wrapped(httpError(429)),
    { code: 429, message: 'Slow down' },
    { type: 'rate_limit_exceeded', message: 'Slow down' },
    new Error('RESOURCE_EXHAUSTED'),
    new Error('You exceeded your current quota'),
    new Error('Rate limit reached for model'),
    new Error('The model is overloaded'),
    new Error('Request timed out'),
    'Too many requests',
  ])('true for %s', (cause) => expect(isFailoverError(cause)).toBe(true));

  it.each([
    ...[400, 401, 403].map((status) => httpError(status, 'quota timeout')),
    httpError(500),
    wrapped(httpError(401)),
    new HaanjiAgentError('ABORTED', 'Stopped.', { cause: httpError(429) }),
    new HaanjiAgentError('INVALID_INPUT', 'Bad.', { cause: httpError(429) }),
    new DOMException('Timeout', 'AbortError'),
    new Error('bad key'),
    undefined,
    null,
  ])('false for %s', (cause) => expect(isFailoverError(cause)).toBe(false));
});

describe('resolveFallbackConfig', () => {
  const both = { AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'k-gemini', GROQ_API_KEY: 'k-groq' };
  const all = { ...both, OPENROUTER_API_KEY: 'k-openrouter', ANTHROPIC_API_KEY: 'k-anthropic' };

  it('picks the first other provider with a key, on its own default model', () => {
    const groq = { configured: true, provider: 'groq', modelId: GROQ.modelId };
    expect(resolveFallbackConfig(both)).toEqual(groq);
    expect(resolveFallbackConfig({ ...both, AI_PROVIDER: '', AI_MODEL: 'gemini-3.8-flash' })).toEqual(groq);
    expect(resolveFallbackConfig({ ...all, AI_PROVIDER: 'groq' })?.provider).toBe('gemini');
    expect(JSON.stringify(resolveFallbackConfig(all))).not.toContain('k-');
  });

  it('follows AI_FALLBACK_PROVIDER, and never replaces a choice that cannot work', () => {
    const pick = (AI_FALLBACK_PROVIDER: string, env = all) =>
      resolveFallbackConfig({ ...env, AI_FALLBACK_PROVIDER })?.provider;
    expect(pick(' Anthropic ')).toBe('anthropic');
    expect(pick('openrouter')).toBe('openrouter');
    expect(pick('none')).toBeUndefined();
    expect(pick('gemini')).toBeUndefined();
    expect(pick('grok')).toBeUndefined();
    expect(resolveFallbackConfig({ ...both, AI_FALLBACK_PROVIDER: 'anthropic' })).toBeNull();
  });

  it('has none without a second key or a working primary', () => {
    expect(resolveFallbackConfig({ GEMINI_API_KEY: 'k' })).toBeNull();
    expect(resolveFallbackConfig({ AI_PROVIDER: 'anthropic', GROQ_API_KEY: 'k' })).toBeNull();
  });

  it('builds the chain', () => {
    expect(createAgentModelChain(both).map(providerOf)).toEqual(['gemini', 'groq']);
    expect(createAgentModelChain({ ...both, AI_FALLBACK_PROVIDER: 'none' }).map(providerOf)).toEqual(['gemini']);
    expect(() => createAgentModelChain({})).toThrow(HaanjiAgentError);
  });
});

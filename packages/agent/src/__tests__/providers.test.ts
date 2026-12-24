import { generateText } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HaanjiAgentError,
  PRICES,
  PROVIDERS,
  createAgentModel,
  estimateCostUsd,
  providerOf,
  resolveAgentConfig,
} from '../index.js';

const ALL_KEYS = {
  GEMINI_API_KEY: 'k-gemini',
  GROQ_API_KEY: 'k-groq',
  OPENROUTER_API_KEY: 'k-openrouter',
  ANTHROPIC_API_KEY: 'k-anthropic',
};

describe('resolveAgentConfig', () => {
  it('detects gemini, then groq, then openrouter, then anthropic', () => {
    const env: Record<string, string> = { ...ALL_KEYS };
    const found: unknown[] = [];
    for (const key of Object.keys(ALL_KEYS)) {
      found.push(resolveAgentConfig(env).provider);
      delete env[key];
    }
    expect(found).toEqual(['gemini', 'groq', 'openrouter', 'anthropic']);
    expect(resolveAgentConfig(env)).toEqual({
      configured: false,
      missingKeyHint: expect.stringContaining('GROQ_API_KEY'),
    });
  });

  it('accepts either Gemini key', () => {
    for (const name of ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY']) {
      expect(resolveAgentConfig({ [name]: 'k' })).toMatchObject({
        configured: true,
        provider: 'gemini',
      });
    }
  });

  it('follows AI_PROVIDER and AI_MODEL over detection', () => {
    expect(
      resolveAgentConfig({ ...ALL_KEYS, AI_PROVIDER: ' OpenRouter ', AI_MODEL: 'a/b' }),
    ).toEqual({ configured: true, provider: 'openrouter', modelId: 'a/b' });
  });

  it('names the missing key, and does not fall back to another provider', () => {
    const config = resolveAgentConfig({ ...ALL_KEYS, GROQ_API_KEY: '  ', AI_PROVIDER: 'groq' });
    expect(config).toMatchObject({ configured: false, provider: 'groq' });
    expect(config.missingKeyHint).toContain('GROQ_API_KEY');
  });

  it('explains an unknown provider', () => {
    const config = resolveAgentConfig({ ...ALL_KEYS, AI_PROVIDER: 'skynet' });
    expect(config.configured).toBe(false);
    expect(config.missingKeyHint).toContain('gemini, groq, openrouter, anthropic');
  });

  it('never returns a key', () => {
    for (const AI_PROVIDER of [...PROVIDERS, undefined]) {
      expect(JSON.stringify(resolveAgentConfig({ ...ALL_KEYS, AI_PROVIDER }))).not.toContain('k-');
    }
  });
});

describe('createAgentModel', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['gemini', 'generativelanguage.googleapis.com'],
    ['groq', 'https://api.groq.com/openai/v1/chat/completions'],
    ['openrouter', 'https://openrouter.ai/api/v1/chat/completions'],
    ['anthropic', 'https://api.anthropic.com/v1/messages'],
  ] as const)('calls %s with its key', async (provider, url) => {
    const fetch = vi.fn(async () => new Response('{}', { status: 400 }));
    vi.stubGlobal('fetch', fetch);
    const model = createAgentModel({ ...ALL_KEYS, AI_PROVIDER: provider });
    expect(providerOf(model)).toBe(provider);
    expect(PRICES[provider]).toHaveProperty([model.modelId]);
    await expect(generateText({ model, prompt: 'hi', maxRetries: 0 })).rejects.toThrow();
    const [calledUrl, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(calledUrl)).toContain(url);
    expect(JSON.stringify([...new Headers(init.headers)])).toContain(`k-${provider}`);
  });

  it('throws when nothing is configured', () => {
    expect(() => createAgentModel({})).toThrow(HaanjiAgentError);
  });
});

describe('estimateCostUsd', () => {
  const M = 1_000_000;
  const before = new Date('2026-12-31T23:00:00Z');

  it('charges input and output per million tokens', () => {
    const usage = { inputTokens: M, outputTokens: M };
    expect(estimateCostUsd('groq', 'openai/gpt-oss-120b', usage)).toBeCloseTo(1.04);
    expect(estimateCostUsd('gemini', 'gemini-3.5-flash-lite', usage)).toBeCloseTo(2.8);
  });

  it('charges cached input at its own rate', () => {
    const usage = { inputTokens: M, outputTokens: 0, cacheReadTokens: 600_000, cacheWriteTokens: 200_000 };
    expect(estimateCostUsd('anthropic', 'claude-sonnet-5-6', usage)).toBeCloseTo(0.4 + 0.06 + 0.5);
  });

  it('follows long-prompt and dated prices', () => {
    const cost = (inputTokens: number) =>
      estimateCostUsd('anthropic', 'claude-haiku-5-5', { inputTokens, outputTokens: 0 });
    expect(cost(100_000)).toBeCloseTo(0.01);
    expect(cost(200_000)).toBeCloseTo(0.1);
    const usage = { inputTokens: M, outputTokens: 0 };
    expect(estimateCostUsd('gemini', 'gemini-3.8-flash', usage, before)).toBeCloseTo(0.75);
    expect(
      estimateCostUsd('gemini', 'gemini-3.8-flash', usage, new Date('2027-01-01T00:00:00Z')),
    ).toBeCloseTo(1.5);
  });

  it('says null, not zero, when it does not know', () => {
    const usage = { inputTokens: 1, outputTokens: 1 };
    expect(estimateCostUsd('groq', 'some/new-model', usage)).toBeNull();
    expect(estimateCostUsd(undefined, 'mock', usage)).toBeNull();
    expect(
      estimateCostUsd('groq', 'openai/gpt-oss-120b', { inputTokens: undefined, outputTokens: 1 }),
    ).toBeNull();
  });
});

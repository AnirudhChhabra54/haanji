import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createOpenAI } from '@ai-sdk/openai';
import { RetryError, type LanguageModel } from 'ai';
import { HaanjiAgentError } from './errors.js';

/** In auto-detection order. */
export const PROVIDERS = ['gemini', 'groq', 'openrouter', 'anthropic'] as const;
export type AgentProvider = (typeof PROVIDERS)[number];

/** A model instance. Plain string ids are excluded: they would route through Vercel's gateway. */
export type AgentModel = Exclude<LanguageModel, string>;

export type Env = Record<string, string | undefined>;

interface ProviderSpec {
  /** Environment variables that may hold the key, first match wins. */
  keys: [string, ...string[]];
  defaultModel: string;
  create(apiKey: string, modelId: string): AgentModel;
}

const SPECS: Record<AgentProvider, ProviderSpec> = {
  gemini: {
    keys: ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'],
    // Google's replacement for gemini-2.5-flash, which was retired on 2026-12-01.
    defaultModel: 'gemini-3.5-flash-lite',
    create: (apiKey, modelId) => createGoogle({ apiKey })(modelId),
  },
  groq: {
    keys: ['GROQ_API_KEY'],
    // Groq's replacement for llama-3.3-70b-versatile, which was shut down on 2026-08-16.
    defaultModel: 'openai/gpt-oss-120b',
    create: (apiKey, modelId) => createGroq({ apiKey })(modelId),
  },
  openrouter: {
    keys: ['OPENROUTER_API_KEY'],
    defaultModel: 'google/gemini-3.5-flash-lite',
    // `.chat`: the provider's default is OpenAI's Responses API, not the chat API.
    create: (apiKey, modelId) =>
      createOpenAI({
        name: 'openrouter',
        baseURL: 'https://openrouter.ai/api/v1',
        apiKey,
      }).chat(modelId),
  },
  anthropic: {
    keys: ['ANTHROPIC_API_KEY'],
    defaultModel: 'claude-haiku-5-5',
    create: (apiKey, modelId) => createAnthropic({ apiKey })(modelId),
  },
};

export interface AgentConfig {
  configured: boolean;
  provider?: AgentProvider;
  modelId?: string;
  /** What to set, when `configured` is false. Never contains a key. */
  missingKeyHint?: string;
}

const read = (env: Env, name: string): string | undefined => env[name]?.trim() || undefined;

const findKey = (env: Env, provider: AgentProvider): string | undefined =>
  SPECS[provider].keys.map((name) => read(env, name)).find(Boolean);

/** Which model the environment selects. Safe to send to a browser. */
export function resolveAgentConfig(env: Env = process.env): AgentConfig {
  const requested = read(env, 'AI_PROVIDER')?.toLowerCase();
  const provider = requested
    ? PROVIDERS.find((name) => name === requested)
    : PROVIDERS.find((name) => findKey(env, name));

  if (!provider) {
    return {
      configured: false,
      missingKeyHint: requested
        ? `AI_PROVIDER must be one of: ${PROVIDERS.join(', ')}.`
        : `Set one of ${PROVIDERS.map((name) => SPECS[name].keys[0]).join(', ')} to turn on the assistant.`,
    };
  }
  const modelId = read(env, 'AI_MODEL') ?? SPECS[provider].defaultModel;
  if (!findKey(env, provider)) {
    return {
      configured: false,
      provider,
      modelId,
      missingKeyHint: `Set ${SPECS[provider].keys.join(' or ')} to use AI_PROVIDER=${provider}.`,
    };
  }
  return { configured: true, provider, modelId };
}

/** The model that the environment selects. Throws `AGENT_NOT_CONFIGURED` when a key is missing. */
export function createAgentModel(env: Env = process.env): AgentModel {
  const { configured, provider, modelId, missingKeyHint } = resolveAgentConfig(env);
  if (!configured || !provider || !modelId) {
    throw new HaanjiAgentError('AGENT_NOT_CONFIGURED', missingKeyHint!);
  }
  return SPECS[provider].create(findKey(env, provider)!, modelId);
}

/**
 * The backup for `resolveAgentConfig`'s provider, or null. `AI_FALLBACK_PROVIDER` names it, and `none`
 * turns it off. When that is empty, it is the first other provider with a key. It always uses its own
 * default model, because `AI_MODEL` belongs to the primary. Safe to send to a browser.
 */
export function resolveFallbackConfig(env: Env = process.env): AgentConfig | null {
  const primary = resolveAgentConfig(env);
  if (!primary.configured) return null;
  const requested = read(env, 'AI_FALLBACK_PROVIDER')?.toLowerCase();
  const provider = PROVIDERS.find(
    (name) =>
      name !== primary.provider && (!requested || name === requested) && findKey(env, name),
  );
  return provider
    ? { configured: true, provider, modelId: SPECS[provider].defaultModel }
    : null;
}

/** The primary model, then its backup if there is one. Throws like `createAgentModel`. */
export function createAgentModelChain(env: Env = process.env): AgentModel[] {
  const primary = createAgentModel(env);
  const provider = resolveFallbackConfig(env)?.provider;
  if (!provider) return [primary];
  const { create, defaultModel } = SPECS[provider];
  return [primary, create(findKey(env, provider)!, defaultModel)];
}

/** Why a turn moved to the backup model. Fixed words, so that no provider text reaches users. */
export type FailoverReason = 'rate_limited' | 'overloaded' | 'timeout';

const REASON_BY_STATUS: Record<number, FailoverReason> = {
  429: 'rate_limited',
  502: 'overloaded',
  503: 'overloaded',
  504: 'timeout',
};

/** Why another provider may succeed where this one failed, or null when it would not help. */
export function failoverReason(cause: unknown): FailoverReason | null {
  if (cause instanceof HaanjiAgentError) {
    return cause.code === 'MODEL_ERROR' ? failoverReason(cause.cause) : null;
  }
  // What the AI SDK throws after its last retry.
  if (RetryError.isInstance(cause)) {
    return cause.reason === 'abort' ? null : failoverReason(cause.lastError);
  }
  if (typeof cause === 'string') return failoverReason({ message: cause });
  if (typeof cause !== 'object' || cause === null) return null;

  // HTTP errors have `statusCode`; errors inside a stream can have only `code` or `type`.
  const { name, message, statusCode, status, code, type } = cause as Record<string, unknown>;
  if (name === 'AbortError') return null;
  const http = [statusCode, status, code].map(Number).find((n) => n >= 400 && n < 600);
  if (http !== undefined && REASON_BY_STATUS[http]) return REASON_BY_STATUS[http];
  // A bad request or key needs fixing, whatever its message says.
  if (http === 400 || http === 401 || http === 403) return null;

  const words = [name, message, status, code, type].filter((v) => typeof v === 'string').join(' ');
  if (/rate.?limit|too many requests|quota|resource.?exhausted/i.test(words)) return 'rate_limited';
  if (/overloaded/i.test(words)) return 'overloaded';
  if (/time.?out|timed out|deadline.?exceeded/i.test(words)) return 'timeout';
  return null;
}

/** True for rate limits, overload and timeouts: errors that another provider may not have. */
export const isFailoverError = (cause: unknown): boolean => failoverReason(cause) !== null;

/** The Haanji provider behind a model instance, or undefined for any other (such as a mock). */
export function providerOf(model: AgentModel): AgentProvider | undefined {
  const [vendor] = model.provider.split('.');
  return vendor === 'google' ? 'gemini' : PROVIDERS.find((name) => name === vendor);
}

export interface TokenUsage {
  /** All input tokens, including cached ones. Undefined when the provider did not report it. */
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** US dollars per million tokens. */
export interface ModelPrice {
  input: number;
  /** Includes reasoning tokens. */
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

interface PriceEntry extends ModelPrice {
  /** Replaces the price for a request with more input tokens than `above`. */
  longPrompt?: ModelPrice & { above: number };
  /** Replaces the price from `date` on. */
  later?: ModelPrice & { date: string };
}

const HAIKU_5_5: PriceEntry = {
  input: 0.1,
  output: 0.5,
  cacheRead: 0.01,
  cacheWrite: 0.125,
  longPrompt: { above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 },
};
const SONNET_5_6: PriceEntry = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const GEMINI_FLASH: PriceEntry = {
  input: 0.75,
  output: 3.75,
  cacheRead: 0.075,
  later: { date: '2027-01-01', input: 1.5, output: 7.5, cacheRead: 0.15 },
};
const GEMINI_FLASH_LITE: PriceEntry = { input: 0.3, output: 2.5, cacheRead: 0.03 };

/**
 * Public pay-as-you-go list prices, checked on 2026-12-24:
 * - https://ai.google.dev/gemini-api/docs/pricing
 * - https://console.groq.com/docs/models (cached input is half price)
 * - https://openrouter.ai/api/v1/models (varies with the upstream that OpenRouter picks)
 * - https://platform.claude.com/docs/en/about-claude/pricing
 *
 * Free tiers, batch discounts, cache storage and taxes are ignored. Models that are not listed
 * have no estimate, rather than a guessed one.
 */
export const PRICES: Record<AgentProvider, Record<string, PriceEntry>> = {
  gemini: {
    'gemini-3.5-flash-lite': GEMINI_FLASH_LITE,
    'gemini-3.6-flash': GEMINI_FLASH,
    'gemini-3.8-flash': GEMINI_FLASH,
  },
  groq: {
    'openai/gpt-oss-120b': { input: 0.33, output: 0.71, cacheRead: 0.165 },
    'openai/gpt-oss-20b': { input: 0.17, output: 0.36, cacheRead: 0.085 },
    'qwen/qwen3.8-27b': { input: 0.8, output: 4, cacheRead: 0.4 },
  },
  openrouter: {
    'google/gemini-3.5-flash-lite': GEMINI_FLASH_LITE,
    'openai/gpt-oss-120b': { input: 0.09, output: 0.36 },
    'anthropic/claude-haiku-5.5': HAIKU_5_5,
    'anthropic/claude-sonnet-5.6': SONNET_5_6,
  },
  anthropic: {
    'claude-haiku-5-5': HAIKU_5_5,
    'claude-haiku-4-5': { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
    'claude-sonnet-5-6': SONNET_5_6,
    'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  },
};

/**
 * Estimated list-price cost of one model request, or null when the model or its usage is unknown.
 * Pass requests one at a time: some prices depend on the size of a single prompt.
 */
export function estimateCostUsd(
  provider: AgentProvider | undefined,
  modelId: string,
  usage: TokenUsage,
  at: Date = new Date(),
): number | null {
  const entry = provider && PRICES[provider][modelId];
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage;
  if (!entry || inputTokens === undefined || outputTokens === undefined) return null;

  let price: ModelPrice = entry;
  if (entry.later && at >= new Date(entry.later.date)) price = entry.later;
  if (entry.longPrompt && inputTokens > entry.longPrompt.above) price = entry.longPrompt;

  const uncached = Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens);
  return (
    (uncached * price.input +
      cacheReadTokens * (price.cacheRead ?? price.input) +
      cacheWriteTokens * (price.cacheWrite ?? price.input) +
      outputTokens * price.output) /
    1_000_000
  );
}

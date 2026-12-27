import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isStepCount, streamText, type LanguageModelUsage, type ModelMessage } from 'ai';
import { HaanjiAgentError } from './errors.js';
import { connectAgentTools, createAgentToolsFromMcpServer, type AgentTools } from './mcp-tools.js';
import {
  buildSystemPrompt,
  detectConversationLimit,
  type AgentUserProfile,
  type CartContext,
} from './prompts.js';
import {
  createAgentModel,
  estimateCostUsd,
  failoverReason,
  providerOf,
  type AgentModel,
  type AgentProvider,
  type FailoverReason,
  type TokenUsage,
} from './providers.js';
import { TraceCollector, failure, type ToolEvent, type ToolTraceEntry } from './trace.js';
import { TurnGate, isObject, messageText, type PendingConfirmation } from './turn-gate.js';

const DEFAULT_MAX_STEPS = 12;
const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const DEFAULT_MAX_RETRIES = 4;
/** With a backup: about 6 seconds of waiting instead of 30 before it takes over. */
const MAX_RETRIES_BEFORE_FAILOVER = 2;

interface TurnOptions {
  /**
   * The conversation, ending with the new user message. Append `responseMessages` from each result
   * to keep tool results in it. Do not drop old user messages: the turn gate counts them.
   */
  messages: ModelMessage[];
  userProfile: AgentUserProfile;
  cartContext?: CartContext | null;
  /** From the previous result. Needed only when `messages` has no tool messages. */
  pendingConfirmation?: PendingConfirmation | null;
  /** From the previous result. Needed only when `messages` has no tool messages. */
  lastOrderId?: string | null;
  /** Defaults to the model selected by the environment. */
  model?: AgentModel;
  /**
   * Finishes the turn if `model` is rate limited, overloaded or timed out before it has said anything
   * or called a tool. Later failures end the turn, so that no tool runs twice.
   */
  fallbackModel?: AgentModel;
  /** Model calls allowed in this turn. */
  maxSteps?: number;
  weatherHint?: string;
  timeOfDay?: string;
  abortSignal?: AbortSignal;
  /** For server logs. `cause` has the original error; do not send it to users. */
  onError?: (error: HaanjiAgentError) => void;
}

type ToolSource =
  | { mcpUrl: string | URL; bearerToken: string; mcpServer?: undefined }
  /** A server in this process, already acting for the authenticated user. */
  | { mcpServer: McpServer; mcpUrl?: undefined; bearerToken?: undefined };

export type HaanjiTurnOptions = TurnOptions & ToolSource;

export type RunHaanjiTurnOptions = HaanjiTurnOptions & {
  onEvent?: (event: HaanjiEvent) => void;
};

export interface HaanjiTurnResult {
  /** Everything said in this turn: the same as all `text_delta` events joined. */
  text: string;
  toolTrace: ToolTraceEntry[];
  /** Summed over all model calls of the turn. */
  usage: TokenUsage;
  latencyMs: number;
  /** The model that answered. `provider` is missing for a model that is not one of `PROVIDERS`. */
  provider?: AgentProvider;
  modelId?: string;
  /** The primary provider, only when the backup answered instead. */
  failoverFrom?: AgentProvider;
  /** Null when the model has no listed price or did not report its usage. */
  estimatedCostUsd: number | null;
  /** Set while a preview is waiting for the user's yes. Pass it to the next turn. */
  pendingConfirmation?: PendingConfirmation;
  /** True when that yes is the second one, for an order over ₹2,000. */
  requiresSecondConfirmation?: boolean;
  /** The reply reached the output limit and is incomplete. `text` ends with a note that says so. */
  truncated?: boolean;
  /** The latest order in the conversation, not only in this turn. */
  lastOrderId?: string;
  /** Append these to `messages` for the next turn. */
  responseMessages: ModelMessage[];
}

export type HaanjiEvent =
  | { type: 'text_delta'; text: string }
  | ToolEvent
  /** The backup model took over. Comes before any text or tool call. */
  | { type: 'model_failover'; from: string; to: string; reason: FailoverReason }
  | { type: 'done'; result: HaanjiTurnResult }
  /** The turn failed. Tools may already have run, so an order may exist: see earlier events. */
  | { type: 'error'; code: HaanjiAgentError['code']; message: string };

/** Lets the model loop and the tools push events while one consumer reads them in order. */
class EventQueue {
  private readonly events: HaanjiEvent[] = [];
  private closed = false;
  private wake = () => {};

  push(event: HaanjiEvent): void {
    this.events.push(event);
    this.wake();
  }

  close(): void {
    this.closed = true;
    this.wake();
  }

  async *drain(): AsyncGenerator<HaanjiEvent, void> {
    for (;;) {
      const event = this.events.shift();
      if (event) yield event;
      else if (this.closed) return;
      else await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

function toAgentError(cause: unknown, signal: AbortSignal): HaanjiAgentError {
  if (signal.aborted) return new HaanjiAgentError('ABORTED', 'This reply was stopped.', { cause });
  if (cause instanceof HaanjiAgentError) return cause;
  return new HaanjiAgentError(
    'MODEL_ERROR',
    'The assistant is having trouble right now. Please try again.',
    { cause },
  );
}

function validate(messages: ModelMessage[]): string {
  const last = messages.at(-1);
  const userText = last?.role === 'user' ? messageText(last) : '';
  if (!userText) {
    throw new HaanjiAgentError('INVALID_INPUT', 'messages must end with a user message that has text.');
  }
  if (messages.some(({ role }) => role === 'system')) {
    throw new HaanjiAgentError('INVALID_INPUT', 'messages must not contain system messages.');
  }
  return userText;
}

/** The user's messages since the last placed order: an old order's limit must not bind a new one. */
export function messagesSinceOrder(messages: readonly ModelMessage[]): string[] {
  const placedAt = messages.findLastIndex(
    ({ role, content }) =>
      role === 'tool' &&
      content.some(
        (part) =>
          part.type === 'tool-result' &&
          part.toolName === 'place_order' &&
          part.output.type === 'json' &&
          isObject(part.output.value) &&
          part.output.value.status === 'placed',
      ),
  );
  return messages
    .slice(placedAt + 1)
    .filter(({ role }) => role === 'user')
    .map(messageText);
}

const CUT_SHORT = '(This reply was cut short because it got too long. Ask me to continue.)';

function addUsage(total: TokenUsage, step: TokenUsage): TokenUsage {
  const add = (a?: number, b?: number) => (a === undefined || b === undefined ? undefined : a + b);
  return {
    inputTokens: add(total.inputTokens, step.inputTokens),
    outputTokens: add(total.outputTokens, step.outputTokens),
    cacheReadTokens: (total.cacheReadTokens ?? 0) + (step.cacheReadTokens ?? 0),
    cacheWriteTokens: (total.cacheWriteTokens ?? 0) + (step.cacheWriteTokens ?? 0),
  };
}

const nameOf = (model: AgentModel): string => providerOf(model) ?? model.provider;

const toTokenUsage = (usage: LanguageModelUsage): TokenUsage => ({
  inputTokens: usage.inputTokens,
  outputTokens: usage.outputTokens,
  cacheReadTokens: usage.inputTokenDetails.cacheReadTokens ?? 0,
  cacheWriteTokens: usage.inputTokenDetails.cacheWriteTokens ?? 0,
});

/** Runs the turn, reporting through `emit`. Throws `HaanjiAgentError`. */
async function executeTurn(
  options: HaanjiTurnOptions,
  emit: (event: HaanjiEvent) => void,
  signal: AbortSignal,
): Promise<HaanjiTurnResult> {
  const startedAt = performance.now();
  const { messages, maxSteps = DEFAULT_MAX_STEPS } = options;
  const userText = validate(messages);
  const { fallbackModel } = options;
  let activeModel = options.model ?? createAgentModel();
  const gate = new TurnGate(options);
  const trace = new TraceCollector(emit);

  let text = '';
  const say = (delta: string) => {
    text += delta;
    emit({ type: 'text_delta', text: delta });
  };
  let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let cost: number | null = 0;

  const userMessages = messagesSinceOrder(messages);
  const wiring = { gate, trace, limit: detectConversationLimit(userMessages) };

  let agentTools: AgentTools | undefined;
  try {
    agentTools = options.mcpServer
      ? await createAgentToolsFromMcpServer(options.mcpServer, wiring)
      : await connectAgentTools(options, wiring);

    const { tools } = agentTools;
    const instructions = buildSystemPrompt({
      ...options,
      userText,
      userMessages,
      pendingConfirmation: gate.pending,
      lastOrderId: gate.lastOrderId,
    });
    let truncated = false;
    let toolCalled = false;

    /** Runs the whole model loop on `activeModel`. */
    const runModel = async (maxRetries: number) => {
      const response = streamText({
        model: activeModel,
        instructions,
        messages,
        tools,
        // Keeps OpenRouter from reserving 65k output tokens (HTTP 402 on low balances).
        maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
        // Ride out transient free-tier 429 bursts without failing the turn.
        maxRetries,
        // Cart changes must happen in the order that the model asked for them.
        toolCallConcurrency: 1,
        stopWhen: isStepCount(maxSteps),
        abortSignal: signal,
        // Errors arrive as stream parts. The default handler would also print them.
        onError: () => {},
      });

      let needsBreak = false;
      for await (const part of response.stream) {
        switch (part.type) {
          case 'text-start':
            needsBreak = text !== '';
            break;
          case 'text-delta':
            if (!part.text) break;
            if (needsBreak) say('\n\n');
            needsBreak = false;
            say(part.text);
            break;
          case 'tool-call':
            toolCalled = true;
            break;
          case 'tool-error':
            // An unknown tool or unreadable arguments: the call never reached a tool.
            if (!trace.entries.some(({ id }) => id === part.toolCallId)) {
              await trace.record(part.toolCallId, part.toolName, part.input, async () =>
                failure('INVALID_TOOL_CALL', 'The tool call was malformed.', 'Correct the call.'),
              );
            }
            break;
          case 'finish-step': {
            truncated = part.finishReason === 'length';
            const step = toTokenUsage(part.usage);
            const stepCost = estimateCostUsd(providerOf(activeModel), activeModel.modelId, step);
            usage = addUsage(usage, step);
            cost = cost === null || stepCost === null ? null : cost + stepCost;
            break;
          }
          case 'error':
            throw part.error;
          case 'abort':
            throw new HaanjiAgentError('ABORTED', 'This reply was stopped.');
        }
      }
      return response.responseMessages;
    };

    let failoverFrom: AgentProvider | undefined;
    let answer: Awaited<ReturnType<typeof runModel>>;
    try {
      answer = await runModel(fallbackModel ? MAX_RETRIES_BEFORE_FAILOVER : DEFAULT_MAX_RETRIES);
    } catch (cause) {
      const reason = failoverReason(cause);
      // Starting over is safe only while the user has seen nothing and no tool can have run.
      const untouched = text === '' && !toolCalled && !trace.started;
      if (!fallbackModel || !reason || !untouched || signal.aborted) throw cause;
      failoverFrom = providerOf(activeModel);
      emit({ type: 'model_failover', from: nameOf(activeModel), to: nameOf(fallbackModel), reason });
      activeModel = fallbackModel;
      answer = await runModel(DEFAULT_MAX_RETRIES);
    }

    const responseMessages: ModelMessage[] = [...answer];
    if (!text) {
      const placed = trace.entries.some(({ result }) => result.status === 'placed');
      say(
        placed
          ? `Your order ${gate.lastOrderId} is placed.`
          : 'Sorry, I could not finish that. Please tell me again what you would like.',
      );
      responseMessages.push({ role: 'assistant', content: text });
    }
    if (truncated) say(`\n\n${CUT_SHORT}`);
    const { pending, lastOrderId } = gate;
    const provider = providerOf(activeModel);
    return {
      text,
      toolTrace: trace.entries,
      usage,
      latencyMs: Math.round(performance.now() - startedAt),
      estimatedCostUsd: cost,
      ...(provider ? { provider } : {}),
      modelId: activeModel.modelId,
      ...(failoverFrom ? { failoverFrom } : {}),
      ...(pending ? { pendingConfirmation: pending } : {}),
      ...(pending?.stage === 'second' ? { requiresSecondConfirmation: true } : {}),
      ...(truncated ? { truncated } : {}),
      ...(lastOrderId ? { lastOrderId } : {}),
      responseMessages,
    };
  } finally {
    await agentTools?.close().catch(() => {});
  }
}

/**
 * One assistant turn as a stream of events, ending with `done` or `error`. It does not throw.
 * To stop the turn, stop reading or use `abortSignal`. A tool call that has already been sent
 * can still take effect.
 */
export async function* streamHaanjiTurn(
  options: HaanjiTurnOptions,
): AsyncGenerator<HaanjiEvent, void> {
  const stop = new AbortController();
  const signal = options.abortSignal
    ? AbortSignal.any([options.abortSignal, stop.signal])
    : stop.signal;
  const queue = new EventQueue();
  void executeTurn(options, (event) => queue.push(event), signal)
    .then((result) => queue.push({ type: 'done', result }))
    .catch((cause: unknown) => {
      const error = toAgentError(cause, signal);
      queue.push({ type: 'error', code: error.code, message: error.message });
      options.onError?.(error);
    })
    .finally(() => queue.close());
  try {
    yield* queue.drain();
  } finally {
    stop.abort();
  }
}

/** One assistant turn. Throws `HaanjiAgentError`; `onEvent` has then already seen the tool calls. */
export async function runHaanjiTurn(options: RunHaanjiTurnOptions): Promise<HaanjiTurnResult> {
  const { onEvent } = options;
  const signal = options.abortSignal ?? new AbortController().signal;
  try {
    const result = await executeTurn(options, (event) => onEvent?.(event), signal);
    onEvent?.({ type: 'done', result });
    return result;
  } catch (cause) {
    const error = toAgentError(cause, signal);
    onEvent?.({ type: 'error', code: error.code, message: error.message });
    options.onError?.(error);
    throw error;
  }
}

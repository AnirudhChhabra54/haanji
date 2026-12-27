import {
  streamHaanjiTurn,
  type AgentModel,
  type HaanjiEvent,
  type HaanjiTurnResult,
} from '@haanji/agent';
import { getTimeSlot, type CommerceService, type User, type Weather } from '@haanji/commerce';
import { createHaanjiMcpServer } from '@haanji/mcp-server';
import { saveTurn, type ChatMessage, type RunningConversation } from './chat-store';
import { toTraceView, type TraceView } from './trace-view';

/** Browser events. As the agent's, but with compact traces and without the model's messages. */
export type ChatEvent =
  | Exclude<HaanjiEvent, { type: 'tool_end' | 'done' | 'preview_ready' | 'error' }>
  | { type: 'error'; code: string; message: string }
  | { type: 'tool_end'; entry: TraceView }
  | {
      type: 'preview_ready';
      confirmationId: string;
      expiresAt: string;
      total: number;
      requiresHighValueReconfirm: boolean;
      /** `second` when an order over ₹2,000 has been confirmed once. */
      stage: 'first' | 'second';
    }
  | {
      type: 'done';
      result: Pick<
        HaanjiTurnResult,
        'text' | 'usage' | 'latencyMs' | 'estimatedCostUsd' | 'provider' | 'failoverFrom'
      >;
    };

function previewEvent(result: Record<string, unknown>, stage: 'first' | 'second'): ChatEvent {
  return {
    type: 'preview_ready',
    confirmationId: String(result.confirmation_id),
    expiresAt: String(result.expires_at),
    total: Number(result.total),
    requiresHighValueReconfirm: result.requires_high_value_reconfirm === true,
    stage,
  };
}

interface ChatTurnInput {
  commerce: CommerceService;
  user: User;
  conversation: RunningConversation;
  message: string;
  weather?: Weather;
  signal: AbortSignal;
  /** Stops the turn like `signal`, but tells the user that it took too long. */
  deadline?: AbortSignal;
  /** Defaults to the model that the environment selects. */
  model?: AgentModel;
  /** Takes over when `model` is rate limited or down. See `HaanjiTurnOptions`. */
  fallbackModel?: AgentModel;
  onError?: (error: unknown) => void;
}

/**
 * One chat turn for the signed-in user, saved to the conversation however it ends.
 *
 * The agent uses the same MCP server and tools as `/mcp`, but in this process: a request from the
 * app to its own URL can deadlock on a busy server and needs to know its own host. The guardrails
 * are in the tools, so they are the same on both paths.
 */
export async function* runChatTurn(input: ChatTurnInput): AsyncGenerator<ChatEvent, void> {
  const { commerce, user, conversation, message, weather, signal, deadline, onError } = input;
  const userMessage = { role: 'user' as const, content: message };
  const trace: TraceView[] = [];
  let text = '';
  let failover: ChatMessage['failover'];
  let result: HaanjiTurnResult | undefined;
  let error = { code: 'ABORTED', message: 'This reply was stopped.' };

  try {
    const events = streamHaanjiTurn({
      messages: [...conversation.model, userMessage],
      userProfile: user,
      cartContext: await commerce.viewCart(user),
      lastOrderId: conversation.lastOrderId,
      mcpServer: createHaanjiMcpServer({ commerce, user }),
      timeOfDay: getTimeSlot(new Date()),
      weatherHint: weather,
      abortSignal: deadline ? AbortSignal.any([signal, deadline]) : signal,
      model: input.model,
      fallbackModel: input.fallbackModel,
      onError,
    });
    for await (const event of events) {
      switch (event.type) {
        case 'tool_end': {
          const view = toTraceView(event.entry);
          trace.push(view);
          yield { type: 'tool_end', entry: view };
          if (event.entry.result.status === 'second_confirmation_required') {
            yield previewEvent(event.entry.result, 'second');
          }
          break;
        }
        case 'preview_ready':
          yield previewEvent(event.preview, 'first');
          break;
        case 'order_placed':
          conversation.lastOrderId = event.orderId;
          yield event;
          break;
        case 'done': {
          result = event.result;
          const { usage, latencyMs, estimatedCostUsd, provider, failoverFrom } = result;
          yield {
            type: 'done',
            result: { text: result.text, usage, latencyMs, estimatedCostUsd, provider, failoverFrom },
          };
          break;
        }
        case 'error':
          error =
            event.code === 'ABORTED' && deadline?.aborted && !signal.aborted
              ? {
                  code: 'TIMED_OUT',
                  message: 'That took too long, so I stopped. Check your cart, then try again.',
                }
              : { code: event.code, message: event.message };
          yield { type: 'error', ...error };
          break;
        case 'model_failover':
          failover = { from: event.from, to: event.to };
          yield event;
          break;
        case 'text_delta':
          text += event.text;
          yield event;
          break;
        default:
          yield event;
      }
    }
  } finally {
    // A failed turn has no complete tool messages. Any preview in it is then unknown to the gate
    // and cannot be confirmed in chat, so the assistant has to show a new one.
    await saveTurn(
      commerce,
      conversation,
      [
        userMessage,
        ...(result?.responseMessages ?? [
          {
            role: 'assistant' as const,
            content: `${text}\n(This reply was cut off. Check the cart before going on.)`.trim(),
          },
        ]),
      ],
      [
        { id: crypto.randomUUID(), role: 'user', text: message, trace: [] },
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: result?.text ?? text,
          trace,
          ...(failover ? { failover } : {}),
          ...(result ? {} : { error }),
        },
      ],
    );
  }
}

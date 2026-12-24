import type { AgentModel } from '@haanji/agent';
import type { CommerceService, User } from '@haanji/commerce';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { beforeAll, describe, expect, it } from 'vitest';
import { clearConversation, getConversation, trimHistory, type ModelMessages } from '@/lib/chat-store';
import { runChatTurn, type ChatEvent } from '@/lib/chat-turn';
import { useMemoryCommerce, type Json } from './helpers';

let commerce: CommerceService;
let user: User;
beforeAll(async () => {
  commerce = await useMemoryCommerce();
  ({ user } = await commerce.auth.createEvalUserAndToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }));
});

type Call = { name: string; args?: (results: Json[]) => object };
type Part = Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;

/** One entry per model step: some text, or one tool call. */
function scripted(steps: (string | Call)[]): AgentModel {
  let next = 0;
  return new MockLanguageModelV4({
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

async function say(message: string, steps: (string | Call)[]): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  const turn = runChatTurn({
    commerce,
    user,
    conversation: getConversation(user.id),
    message,
    model: scripted(steps),
    signal: new AbortController().signal,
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
    const { display, lastOrderId } = getConversation(user.id);
    expect(lastOrderId).toMatch(/^ORD-/);
    expect(display.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(display[1]!.trace.map((t) => t.outcome)).toEqual(['allowed', 'allowed', 'blocked']);
  });

  it('refuses an earlier confirmation once the conversation is gone', async () => {
    await say('again', [add, preview, 'Haan ji?']);
    const id = JSON.stringify(getConversation(user.id).model).match(/"confirmation_id":"([^"]+)"/g)!.at(-1)!;
    clearConversation(user.id);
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
    expect(getConversation(user.id).display.at(-1)?.error?.code).toBe('MODEL_ERROR');
    expect((await say('hello again', ['Haan ji?'])).at(-1)?.type).toBe('done');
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

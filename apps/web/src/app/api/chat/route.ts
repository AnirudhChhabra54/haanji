import { createAgentModelChain, resolveAgentConfig, resolveFallbackConfig } from '@haanji/agent';
import { after } from 'next/server';
import { z } from 'zod';
import {
  acquireRunLease,
  clearConversation,
  getConversation,
  releaseRunLease,
} from '@/lib/chat-store';
import { runChatTurn } from '@/lib/chat-turn';
import { getCommerce } from '@/lib/commerce';
import { HttpError, limitShared, logUnexpected, readBody, userRoute } from '@/lib/http';
import { DAY, clientIp, dailyChatCap } from '@/lib/rate-limit';
import { weather } from '@/lib/schemas';
import { sseResponse } from '@/lib/sse';
import { voiceAvailable } from '@/lib/transcribe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;
/** Stop well before the platform kills the function, so that the partial reply is still saved. */
const TURN_MS = 100_000;

/** What to set in `.env` for each provider. */
const SETUP = [
  { provider: 'gemini', label: 'Google Gemini', env: 'GEMINI_API_KEY' },
  { provider: 'groq', label: 'Groq', env: 'GROQ_API_KEY' },
  { provider: 'openrouter', label: 'OpenRouter', env: 'OPENROUTER_API_KEY' },
  { provider: 'anthropic', label: 'Anthropic', env: 'ANTHROPIC_API_KEY' },
];

function aiStatus() {
  const { configured, provider, modelId, missingKeyHint } = resolveAgentConfig();
  return configured
    ? { configured, provider, modelId, fallbackProvider: resolveFallbackConfig()?.provider }
    : { configured, provider, hint: missingKeyHint, options: SETUP };
}
export type AiStatus = ReturnType<typeof aiStatus>;

export const GET = userRoute(async (user) =>
  Response.json({
    ai: aiStatus(),
    voiceAvailable: voiceAvailable(),
    messages: (await getConversation(await getCommerce(), user.id)).display,
  }),
);

export const DELETE = userRoute(async (user) => {
  await clearConversation(await getCommerce(), user.id);
  return Response.json({ ok: true });
});

// Only the new message is read. Any history in the body is ignored: see lib/chat-store.ts.
const body = z.object({
  message: z.string().trim().min(1).max(2000),
  weather: weather.optional(),
});

function keepAlive(work: Promise<void>): void {
  try {
    after(() => work);
  } catch {
    // Outside a Next.js request, as in tests, there is nothing to keep alive.
  }
}

/** Streams one reply. Events are listed in `ChatEvent` in lib/chat-turn.ts. */
export const POST = userRoute(async (user, request) => {
  const deadline = AbortSignal.timeout(TURN_MS);
  const input = await readBody(request, body);
  const commerce = await getCommerce();
  await limitShared(commerce, `chat:user:${user.id}`, 30);
  await limitShared(commerce, `chat:ip:${clientIp(request)}`, 60);

  const ai = aiStatus();
  if (!ai.configured) {
    return sseResponse(request, async ({ send }) =>
      send('error', {
        type: 'error',
        code: 'AI_NOT_CONFIGURED',
        message: `The chat assistant has no API key yet. ${ai.hint} Browse, cart, orders, group orders and /mcp all work without one.`,
        provider: ai.provider,
        options: ai.options,
      }),
    );
  }

  const conversation = await acquireRunLease(commerce, user.id);
  if (!conversation) {
    throw new HttpError(409, 'CHAT_BUSY', 'Haanji is still replying to your last message.');
  }
  try {
    // Counted last, so that refused requests do not use up everyone's allowance.
    await limitShared(
      commerce,
      'chat:day',
      dailyChatCap(),
      DAY,
      'Chat has reached its limit for today. Browsing, cart and orders still work.',
    );
  } catch (error) {
    await releaseRunLease(commerce, conversation);
    throw error;
  }

  let finished = () => {};
  // If the reader leaves, keep a serverless instance alive until the turn is stored.
  keepAlive(new Promise<void>((resolve) => (finished = resolve)));
  return sseResponse(
    request,
    async ({ send }, gone) => {
      try {
        // Chosen again for every message, so each turn starts on the primary.
        const [model, fallbackModel] = createAgentModelChain();
        const events = runChatTurn({
          ...input,
          model,
          fallbackModel,
          commerce,
          user,
          conversation,
          signal: gone,
          deadline,
          // The provider's own error can contain a key, so only its type is logged.
          onError: (error) =>
            logUnexpected('chat', new Error(error instanceof Error ? error.message : 'unknown')),
        });
        for await (const event of events) send(event.type, event);
      } catch (error) {
        logUnexpected('chat', error);
        send('error', {
          type: 'error',
          code: 'INTERNAL_ERROR',
          message: 'Something went wrong. Check your cart, then try again.',
        });
      } finally {
        // Does nothing after a normal turn, which has already saved and released it.
        await releaseRunLease(commerce, conversation).catch((error: unknown) =>
          logUnexpected('chat lease', error),
        );
        finished();
      }
    },
    // Chat runs the MCP tools in this process; external clients use the same tools over /mcp.
    { 'X-Haanji-Tool-Transport': 'in-process-mcp' },
  );
});

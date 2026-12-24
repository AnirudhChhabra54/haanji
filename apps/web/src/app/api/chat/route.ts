import { resolveAgentConfig } from '@haanji/agent';
import { z } from 'zod';
import { clearConversation, getConversation } from '@/lib/chat-store';
import { runChatTurn } from '@/lib/chat-turn';
import { getCommerce } from '@/lib/commerce';
import { HttpError, limit, logUnexpected, readBody, userRoute } from '@/lib/http';
import { chatLimiter } from '@/lib/rate-limit';
import { weather } from '@/lib/schemas';
import { sseResponse } from '@/lib/sse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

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
    ? { configured, provider, modelId }
    : { configured, provider, hint: missingKeyHint, options: SETUP };
}
export type AiStatus = ReturnType<typeof aiStatus>;

export const GET = userRoute(async (user) =>
  Response.json({ ai: aiStatus(), messages: getConversation(user.id).display }),
);

export const DELETE = userRoute(async (user) => {
  clearConversation(user.id);
  return Response.json({ ok: true });
});

// Only the new message is read. Any history in the body is ignored: see lib/chat-store.ts.
const body = z.object({
  message: z.string().trim().min(1).max(2000),
  weather: weather.optional(),
});

/** Streams one reply. Events are listed in `ChatEvent` in lib/chat-turn.ts. */
export const POST = userRoute(async (user, request) => {
  const input = await readBody(request, body);
  limit(chatLimiter, user.id);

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

  const conversation = getConversation(user.id);
  if (conversation.running) {
    throw new HttpError(409, 'CHAT_BUSY', 'Haanji is still replying to your last message.');
  }
  const running = new AbortController();
  conversation.running = running;
  let commerce;
  try {
    commerce = await getCommerce();
  } catch (error) {
    conversation.running = null;
    throw error;
  }

  return sseResponse(
    request,
    async ({ send }, gone) => {
      try {
        const events = runChatTurn({
          ...input,
          commerce,
          user,
          conversation,
          signal: AbortSignal.any([gone, running.signal]),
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
        conversation.running = null;
      }
    },
    // Chat runs the MCP tools in this process; external clients use the same tools over /mcp.
    { 'X-Haanji-Tool-Transport': 'in-process-mcp' },
  );
});

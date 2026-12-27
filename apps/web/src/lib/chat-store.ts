import type { HaanjiTurnResult } from '@haanji/agent';
import type { CommerceService, StoredChat } from '@haanji/commerce';
import type { TraceView } from './trace-view';

/**
 * Chat history, kept on the server.
 *
 * The agent's turn gate decides from this history whether the user has replied since a
 * confirmation was issued. So the browser sends only its new message, and never history.
 *
 * It is stored in Postgres (or PGlite), one conversation per user, so "haan ji" works on whichever
 * server instance it reaches. A lease in the same row lets one reply run at a time.
 */
export type ModelMessages = HaanjiTurnResult['responseMessages'];

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  trace: TraceView[];
  /** Provider names, when the backup model answered. */
  failover?: { from: string; to: string };
  error?: { code: string; message: string };
}

export interface Conversation {
  /** What the model and the turn gate see. */
  model: ModelMessages;
  /** What the browser shows. */
  display: ChatMessage[];
  lastOrderId: string | null;
}

/** A conversation that this request may write to, until it is saved or released. */
export interface RunningConversation extends Conversation {
  userId: string;
  lease: Date;
}

/** Longer than the chat route's `maxDuration`, after which the reply is certainly dead. */
export const LEASE_MS = 125_000;
const MAX_TURNS = 30;
const MAX_CHARS = 200_000;
const MAX_DISPLAY = 100;
/** Below the 4.5 MB that a Vercel function can return. */
const MAX_DISPLAY_CHARS = 1_000_000;

const toConversation = (chat: StoredChat): Conversation => ({
  model: chat.modelMessages as ModelMessages,
  display: chat.displayMessages as ChatMessage[],
  lastOrderId: chat.lastOrderId,
});

export const getConversation = async (
  { chats }: CommerceService,
  userId: string,
): Promise<Conversation> => toConversation(await chats.load(userId));

/** A reply still running for the old conversation loses its lease, so it saves nothing. */
export const clearConversation = ({ chats }: CommerceService, userId: string): Promise<void> =>
  chats.clear(userId);

/** The conversation, reserved for one reply. Null while another reply is being written. */
export async function acquireRunLease(
  { chats }: CommerceService,
  userId: string,
): Promise<RunningConversation | null> {
  const chat = await chats.acquire(userId, LEASE_MS);
  return chat && { ...toConversation(chat), userId, lease: chat.lease };
}

/** For a reply that never started. `saveTurn` releases the lease of one that did. */
export const releaseRunLease = (
  { chats }: CommerceService,
  { userId, lease }: RunningConversation,
): Promise<void> => chats.release(userId, lease);

/**
 * Drop the oldest turns, always whole ones, so that a tool result keeps its call. The gate counts
 * turns in the messages it is given, so dropping a prefix does not change its answers. A preview
 * that is dropped can no longer be used, which is the safe outcome.
 */
export function trimHistory(messages: ModelMessages): ModelMessages {
  const starts = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []));
  let from = Math.max(0, starts.length - MAX_TURNS);
  let kept = messages.slice(starts[from] ?? 0);
  while (from < starts.length - 1 && JSON.stringify(kept).length > MAX_CHARS) {
    from += 1;
    kept = messages.slice(starts[from]);
  }
  return kept;
}

function trimDisplay(messages: ChatMessage[]): ChatMessage[] {
  let kept = messages.slice(-MAX_DISPLAY);
  while (kept.length > 2 && JSON.stringify(kept).length > MAX_DISPLAY_CHARS) kept = kept.slice(2);
  return kept;
}

/** Stores the finished turn and releases the lease. */
export async function saveTurn(
  { chats }: CommerceService,
  conversation: RunningConversation,
  added: ModelMessages,
  shown: ChatMessage[],
): Promise<void> {
  const { userId, lease, model, display, lastOrderId } = conversation;
  await chats.save(userId, lease, {
    modelMessages: trimHistory([...model, ...added]),
    displayMessages: trimDisplay([...display, ...shown]),
    lastOrderId,
  });
}

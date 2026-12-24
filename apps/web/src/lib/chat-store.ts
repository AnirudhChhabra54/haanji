import type { HaanjiTurnResult } from '@haanji/agent';
import type { TraceView } from './trace-view';

/**
 * Chat history, kept on the server.
 *
 * The agent's turn gate decides from this history whether the user has replied since a
 * confirmation was issued. So the browser sends only its new message, and never history.
 *
 * Durability: this is memory, one conversation per user. After a restart, or on another serverless
 * instance, the conversation starts empty. That is safe: the gate refuses a confirmation it did
 * not see being issued, so the assistant shows a new preview and asks again. Carts, previews made
 * with the buttons, and orders are in the database and are not affected. To keep chats across
 * instances, store `Conversation` in a table or Redis behind these functions.
 */
export type ModelMessages = HaanjiTurnResult['responseMessages'];

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  trace: TraceView[];
  error?: { code: string; message: string };
}

export interface Conversation {
  /** What the model and the turn gate see. */
  model: ModelMessages;
  /** What the browser shows. */
  display: ChatMessage[];
  lastOrderId: string | null;
  /** Set while a reply is being written. */
  running: AbortController | null;
}

const MAX_USERS = 2000;
const MAX_TURNS = 30;
const MAX_CHARS = 200_000;
const MAX_DISPLAY = 100;

declare global {
  // eslint-disable-next-line no-var
  var __haanjiChatStore: Map<string, Conversation> | undefined;
}
const store = (): Map<string, Conversation> => (globalThis.__haanjiChatStore ??= new Map());

export function getConversation(userId: string): Conversation {
  const all = store();
  const conversation = all.get(userId) ?? { model: [], display: [], lastOrderId: null, running: null };
  // Re-inserting keeps the map ordered by last use, so the first key is the one to drop.
  all.delete(userId);
  all.set(userId, conversation);
  if (all.size > MAX_USERS) all.delete(all.keys().next().value!);
  return conversation;
}

export function clearConversation(userId: string): void {
  store().get(userId)?.running?.abort();
  store().delete(userId);
}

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

export function saveTurn(conversation: Conversation, added: ModelMessages, shown: ChatMessage[]): void {
  conversation.model = trimHistory([...conversation.model, ...added]);
  conversation.display = [...conversation.display, ...shown].slice(-MAX_DISPLAY);
}

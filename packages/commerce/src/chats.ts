import { and, eq, isNull, lte, or } from 'drizzle-orm';
import type { Db } from './db/client.js';
import { chatConversations } from './db/schema.js';

/** Messages are opaque here: the chat app owns their shape. */
export interface StoredChat {
  modelMessages: unknown[];
  displayMessages: unknown[];
  lastOrderId: string | null;
}

const toChat = (row: typeof chatConversations.$inferSelect): StoredChat => ({
  modelMessages: JSON.parse(row.modelMessages) as unknown[],
  displayMessages: JSON.parse(row.displayMessages) as unknown[],
  lastOrderId: row.lastOrderId,
});

/**
 * Chat history, shared by all server instances. One reply is written at a time: `acquire` takes a
 * lease that expires by itself if the server dies. The lease's own value must be given back to save,
 * so a reply that lost its lease, or whose chat was cleared, cannot overwrite what came after it.
 */
export function createChatService(db: Db, now: () => number) {
  const held = (userId: string, lease: Date) =>
    and(eq(chatConversations.userId, userId), eq(chatConversations.runningUntil, lease));

  return {
    async load(userId: string): Promise<StoredChat> {
      const [row] = await db
        .select()
        .from(chatConversations)
        .where(eq(chatConversations.userId, userId));
      return row ? toChat(row) : { modelMessages: [], displayMessages: [], lastOrderId: null };
    },

    /** Null while another reply is being written. */
    async acquire(userId: string, leaseMs: number): Promise<(StoredChat & { lease: Date }) | null> {
      const at = now();
      const lease = new Date(at + leaseMs);
      const [row] = await db
        .insert(chatConversations)
        .values({ userId, runningUntil: lease, updatedAt: new Date(at) })
        .onConflictDoUpdate({
          target: chatConversations.userId,
          set: { runningUntil: lease },
          setWhere: or(
            isNull(chatConversations.runningUntil),
            lte(chatConversations.runningUntil, new Date(at)),
          ),
        })
        .returning();
      return row ? { ...toChat(row), lease } : null;
    },

    /** Stores the chat and ends the lease. False when the lease was no longer held. */
    async save(userId: string, lease: Date, chat: StoredChat): Promise<boolean> {
      const saved = await db
        .update(chatConversations)
        .set({
          modelMessages: JSON.stringify(chat.modelMessages),
          displayMessages: JSON.stringify(chat.displayMessages),
          lastOrderId: chat.lastOrderId,
          runningUntil: null,
          updatedAt: new Date(now()),
        })
        .where(held(userId, lease))
        .returning({ userId: chatConversations.userId });
      return saved.length === 1;
    },

    async release(userId: string, lease: Date): Promise<void> {
      await db.update(chatConversations).set({ runningUntil: null }).where(held(userId, lease));
    },

    async clear(userId: string): Promise<void> {
      await db.delete(chatConversations).where(eq(chatConversations.userId, userId));
    },
  };
}

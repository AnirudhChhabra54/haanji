import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildCommerceService,
  carts,
  createDb,
  dishes,
  ensureSchema,
  ensureSeeded,
  rateLimits,
  schemaVersion,
  type DbHandle,
} from '../index.js';

/** Real Postgres too, when a disposable database is given. CI does; DATABASE_URL is never used. */
const postgresUrl = process.env.TEST_DATABASE_URL;
const MINUTE = 60_000;

describe.each([
  { mode: 'memory' as const, url: undefined },
  ...(postgresUrl ? [{ mode: 'postgres' as const, url: postgresUrl }] : []),
])('state shared by server instances, on $mode', (options) => {
  let handle: DbHandle;
  let now = Date.UTC(2026, 0, 15, 7);
  // Two services on one database stand for two instances.
  let one: ReturnType<typeof buildCommerceService>;
  let two: typeof one;
  beforeAll(async () => {
    handle = await createDb(options);
    await ensureSeeded(handle.db);
    one = buildCommerceService(handle.db, () => now);
    two = buildCommerceService(handle.db, () => now);
  });
  afterAll(() => handle.close());

  const newUser = async () =>
    (await one.auth.createEvalUserAndToken({ diet: 'veg', allergens: [], city: 'Pune' })).user;

  describe('rate limits', () => {
    it('count across instances, and start again in the next window', async () => {
      const key = randomUUID();
      expect(await one.rateLimits.take(key, 2, MINUTE)).toBe(0);
      expect(await two.rateLimits.take(key, 2, MINUTE)).toBe(0);
      now += 15_000;
      expect(await one.rateLimits.take(key, 2, MINUTE)).toBe(45);
      expect(await one.rateLimits.take(randomUUID(), 2, MINUTE)).toBe(0);
      now += 45_000;
      expect(await two.rateLimits.take(key, 2, MINUTE)).toBe(0);
    });

    it('let exactly the allowed number through when many arrive at once', async () => {
      const key = randomUUID();
      const waits = await Promise.all(
        Array.from({ length: 30 }, (_, i) => (i % 2 ? one : two).rateLimits.take(key, 10, MINUTE)),
      );
      expect(waits.filter((wait) => wait === 0)).toHaveLength(10);
    });

    it('delete old windows', async () => {
      const key = randomUUID();
      await one.rateLimits.take(key, 1, MINUTE);
      now += 3 * 24 * 60 * MINUTE;
      await one.rateLimits.take(randomUUID(), 1, MINUTE);
      expect(await handle.db.select().from(rateLimits).where(eq(rateLimits.key, key))).toEqual([]);
    });
  });

  describe('chats', () => {
    // NUL and half a surrogate pair cannot be stored in jsonb.
    const chat = { modelMessages: [{ text: 'haan \0 \ud800' }], displayMessages: [1], lastOrderId: 'ORD-1' };

    it('saved by one instance are read by another', async () => {
      const { id } = await newUser();
      expect(await two.chats.load(id)).toEqual({ modelMessages: [], displayMessages: [], lastOrderId: null });
      const { lease } = (await one.chats.acquire(id, MINUTE))!;
      expect(await one.chats.save(id, lease, chat)).toBe(true);
      expect(await two.chats.load(id)).toEqual(chat);
      expect(await two.chats.acquire(id, MINUTE)).toMatchObject(chat);
    });

    it('let one reply run at a time, until it is released or its lease runs out', async () => {
      const { id } = await newUser();
      const got = await Promise.all([one, two, one, two].map((s) => s.chats.acquire(id, MINUTE)));
      const held = got.filter((lease) => lease !== null);
      expect(held).toHaveLength(1);
      await two.chats.release(id, held[0]!.lease);
      const crashed = (await one.chats.acquire(id, MINUTE))!;
      now += MINUTE - 1;
      expect(await two.chats.acquire(id, MINUTE)).toBeNull();
      now += 1;
      const next = (await two.chats.acquire(id, MINUTE))!;
      // The first reply turns out to be alive. It can neither save nor release what is not its own.
      expect(await one.chats.save(id, crashed.lease, chat)).toBe(false);
      await one.chats.release(id, crashed.lease);
      expect(await one.chats.acquire(id, MINUTE)).toBeNull();
      expect(await two.chats.save(id, next.lease, chat)).toBe(true);
    });

    it('stay cleared when a reply was still running', async () => {
      const { id } = await newUser();
      const { lease } = (await one.chats.acquire(id, MINUTE))!;
      await two.chats.clear(id);
      expect(await one.chats.save(id, lease, chat)).toBe(false);
      expect((await two.chats.load(id)).modelMessages).toEqual([]);
    });
  });

  describe('schema version', () => {
    it('makes a warm start one query', async () => {
      const select = vi.spyOn(handle.db, 'select');
      const transaction = vi.spyOn(handle.db, 'transaction');
      await ensureSeeded(handle.db);
      expect([select.mock.calls.length, transaction.mock.calls.length]).toEqual([1, 0]);
      select.mockRestore();
      transaction.mockRestore();
    });

    it('upgrades a database from an older version and keeps its data', async () => {
      const { id } = await newUser();
      await one.addToCart({ id }, { dishId: 'D0001', maxTotal: 900 });
      await handle.db.execute(sql`ALTER TABLE carts DROP COLUMN exclude_allergens`);
      await handle.db.execute(sql`DROP TABLE chat_conversations`);
      await handle.db.execute(sql`DROP TABLE schema_version`);
      await ensureSchema(handle.db);
      expect(await handle.db.select().from(schemaVersion)).toHaveLength(1);
      const [cart] = await handle.db.select().from(carts).where(eq(carts.userId, id));
      expect(cart).toMatchObject({ maxTotal: 900, excludeAllergens: [] });
      expect((await one.chats.load(id)).displayMessages).toEqual([]);
    });

    it('still restores missing dishes when the schema is current', async () => {
      await handle.db.delete(dishes).where(eq(dishes.id, 'D3000'));
      await ensureSeeded(handle.db);
      expect(await handle.db.select().from(dishes).where(eq(dishes.id, 'D3000'))).toHaveLength(1);
    });
  });
});

import { eq } from 'drizzle-orm';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  CITIES,
  CITY_CENTERS,
  countCatalog,
  createDb,
  dishes,
  ensureSeeded,
  haversineKm,
  loadDataset,
  restaurants,
  seed,
  type DbHandle,
} from '../index.js';

let handle: DbHandle;
beforeAll(async () => {
  handle = await createDb({ mode: 'memory' });
});
afterAll(() => handle.close());

it('loads exactly 120 restaurants and 3,000 dishes, however often it runs', async () => {
  const expected = { restaurants: 120, dishes: 3000 };
  expect(await seed(handle.db)).toEqual(expected);
  expect(await seed(handle.db)).toEqual(expected);
  await ensureSeeded(handle.db);
  expect(await countCatalog(handle.db)).toEqual(expected);
});

it('stores every row exactly as in the dataset', async () => {
  const data = await loadDataset();
  expect(await handle.db.select().from(restaurants).orderBy(restaurants.id)).toEqual(
    data.restaurants,
  );
  expect(await handle.db.select().from(dishes).orderBy(dishes.id)).toEqual(data.dishes);
  expect([data.restaurants[0]!.id, data.restaurants.at(-1)!.id]).toEqual(['R001', 'R120']);
  expect([data.dishes[0]!.id, data.dishes.at(-1)!.id]).toEqual(['D0001', 'D3000']);
});

it('restores changed rows on reseed', async () => {
  await handle.db.update(dishes).set({ price: 1 }).where(eq(dishes.id, 'D0001'));
  await seed(handle.db);
  const [row] = await handle.db.select().from(dishes).where(eq(dishes.id, 'D0001'));
  expect(row!.price).toBe(343);
});

it('has a centre near the restaurants of all six cities', async () => {
  expect(CITIES).toHaveLength(6);
  for (const r of (await loadDataset()).restaurants) {
    expect(haversineKm(r, CITY_CENTERS[r.city as keyof typeof CITY_CENTERS])).toBeLessThan(20);
  }
});

it('keeps on-disk PGlite data between runs', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'haanji-'));
  try {
    const first = await createDb({ mode: 'pglite', dataDir });
    await ensureSeeded(first.db);
    await first.close();
    const second = await createDb({ mode: 'pglite', dataDir });
    expect(await countCatalog(second.db)).toEqual({ restaurants: 120, dishes: 3000 });
    await second.close();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

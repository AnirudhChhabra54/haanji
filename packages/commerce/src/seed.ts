import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { count, getTableColumns, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { Db } from './db/client.js';
import { SETUP_LOCK, applySchema, ensureSchema, readSetup } from './db/ensure-schema.js';
import { dishes, restaurants, type DishRow, type RestaurantRow, type VegType } from './db/schema.js';
import { findUp } from './paths.js';

export { CITY_CENTERS } from './geo.js';

export const EXPECTED_COUNTS = { restaurants: 120, dishes: 3000 } as const;

const DATASET = join('data', 'raw', 'twiggy_genie_v1');
const BATCH_SIZE = 500;

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

function datasetDir(): string {
  const dir =
    process.env.HAANJI_DATASET_DIR ??
    findUp(DATASET) ??
    findUp(DATASET, dirname(fileURLToPath(import.meta.url)));
  if (!dir) throw new Error(`Dataset not found: ${DATASET}. Set HAANJI_DATASET_DIR.`);
  return dir;
}

export async function loadDataset(
  dir: string = datasetDir(),
): Promise<{ restaurants: RestaurantRow[]; dishes: DishRow[] }> {
  const read = async (file: string) => JSON.parse(await readFile(join(dir, file), 'utf8'));
  const [rawRestaurants, rawDishes] = (await Promise.all([
    read('restaurants.json'),
    read('dishes.json'),
  ])) as [RawRestaurant[], RawDish[]];
  return {
    restaurants: rawRestaurants.map(({ open_hours, is_open, price_band, ...rest }) => ({
      ...rest,
      openHours: open_hours,
      isOpen: is_open,
      priceBand: price_band,
    })),
    dishes: rawDishes.map(
      ({ restaurant_id, veg_type, jain_friendly, spice_level, prep_minutes, ...rest }) => ({
        ...rest,
        restaurantId: restaurant_id,
        vegType: veg_type,
        jainFriendly: jain_friendly,
        spiceLevel: spice_level,
        prepMinutes: prep_minutes,
      }),
    ),
  };
}

/** `SET column = excluded.column` for every column except the id. */
function overwriteAll(table: PgTable) {
  return Object.fromEntries(
    Object.entries(getTableColumns(table))
      .filter(([key]) => key !== 'id')
      .map(([key, column]) => [key, sql`excluded.${sql.identifier(column.name)}`]),
  );
}

const batches = <T>(rows: T[]): T[][] =>
  Array.from({ length: Math.ceil(rows.length / BATCH_SIZE) }, (_, i) =>
    rows.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE),
  );

export async function countCatalog(db: Db): Promise<{ restaurants: number; dishes: number }> {
  const [r] = await db.select({ n: count() }).from(restaurants);
  const [d] = await db.select({ n: count() }).from(dishes);
  return { restaurants: r?.n ?? 0, dishes: d?.n ?? 0 };
}

async function upsertCatalog(tx: Db): Promise<void> {
  const data = await loadDataset();
  for (const rows of batches(data.restaurants)) {
    await tx
      .insert(restaurants)
      .values(rows)
      .onConflictDoUpdate({ target: restaurants.id, set: overwriteAll(restaurants) });
  }
  for (const rows of batches(data.dishes)) {
    await tx
      .insert(dishes)
      .values(rows)
      .onConflictDoUpdate({ target: dishes.id, set: overwriteAll(dishes) });
  }
}

/** Load the dataset, restoring any changed catalogue rows. Running it again changes nothing. */
export async function seed(db: Db): Promise<{ restaurants: number; dishes: number }> {
  await ensureSchema(db);
  await db.transaction(async (tx) => {
    await tx.execute(SETUP_LOCK);
    await upsertCatalog(tx);
  });
  return countCatalog(db);
}

/** Create the schema, and load the dataset only when rows are missing. One query on a warm start. */
export async function ensureSeeded(db: Db): Promise<void> {
  const isComplete = (n: { restaurants: number; dishes: number }) =>
    n.restaurants >= EXPECTED_COUNTS.restaurants && n.dishes >= EXPECTED_COUNTS.dishes;
  const setup = await readSetup(db);
  if (setup.schemaReady && isComplete(setup)) return;
  if (!setup.schemaReady) await applySchema(db);
  await db.transaction(async (tx) => {
    await tx.execute(SETUP_LOCK);
    // Another instance may have seeded while this one waited for the lock.
    if (!isComplete(await countCatalog(tx))) await upsertCatalog(tx);
  });
}

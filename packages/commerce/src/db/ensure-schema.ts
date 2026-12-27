import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { schemaVersion } from './schema.js';

/** Keep in step with ./schema.ts. One statement per entry: drivers reject batches. */
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    name text NOT NULL,
    city text NOT NULL,
    address text NOT NULL,
    lat double precision NOT NULL,
    lng double precision NOT NULL,
    diet text NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
    allergens jsonb NOT NULL DEFAULT '[]'::jsonb,
    default_budget integer,
    is_eval_user boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS mcp_tokens (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label text NOT NULL,
    token_prefix text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    revoked_at timestamptz,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS restaurants (
    id text PRIMARY KEY,
    name text NOT NULL,
    city text NOT NULL,
    cuisine text NOT NULL,
    description text NOT NULL,
    lat double precision NOT NULL,
    lng double precision NOT NULL,
    rating double precision NOT NULL,
    open_hours text NOT NULL,
    is_open boolean NOT NULL,
    price_band integer NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS dishes (
    id text PRIMARY KEY,
    restaurant_id text NOT NULL REFERENCES restaurants(id),
    name text NOT NULL,
    veg_type text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
    jain_friendly boolean NOT NULL,
    spice_level integer NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
    allergens jsonb NOT NULL DEFAULT '[]'::jsonb,
    price integer NOT NULL CHECK (price >= 0),
    prep_minutes integer NOT NULL,
    rating double precision NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS group_sessions (
    code text PRIMARY KEY,
    host_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id text REFERENCES restaurants(id),
    status text NOT NULL CHECK (status IN ('open','ordered','closed')),
    title text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS carts (
    user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id text REFERENCES restaurants(id),
    max_total integer,
    group_code text REFERENCES group_sessions(code) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS cart_items (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dish_id text NOT NULL REFERENCES dishes(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (user_id, dish_id)
  )`,
  `CREATE TABLE IF NOT EXISTS confirmation_tokens (
    token text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    phase text NOT NULL CHECK (phase IN ('preview','reconfirm')),
    cart_hash text NOT NULL,
    acknowledge_over_budget boolean NOT NULL DEFAULT false,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    invalidated_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS orders (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id text NOT NULL REFERENCES restaurants(id),
    status text NOT NULL,
    total integer NOT NULL,
    delivery_address text NOT NULL,
    eta_minutes integer NOT NULL,
    placed_at timestamptz NOT NULL,
    cancelled_at timestamptz,
    group_code text
  )`,
  `CREATE TABLE IF NOT EXISTS order_items (
    id text PRIMARY KEY,
    order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    dish_id text NOT NULL REFERENCES dishes(id),
    dish_name text NOT NULL,
    unit_price integer NOT NULL,
    quantity integer NOT NULL CHECK (quantity > 0)
  )`,
  `CREATE TABLE IF NOT EXISTS group_participants (
    id text PRIMARY KEY,
    group_code text NOT NULL REFERENCES group_sessions(code) ON DELETE CASCADE,
    display_name text NOT NULL,
    diet text NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
    allergens jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS group_cart_items (
    id text PRIMARY KEY,
    group_code text NOT NULL REFERENCES group_sessions(code) ON DELETE CASCADE,
    participant_id text NOT NULL REFERENCES group_participants(id) ON DELETE CASCADE,
    dish_id text NOT NULL REFERENCES dishes(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE carts ADD COLUMN IF NOT EXISTS exclude_allergens jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `CREATE TABLE IF NOT EXISTS chat_conversations (
    user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    model_messages text NOT NULL DEFAULT '[]',
    display_messages text NOT NULL DEFAULT '[]',
    last_order_id text,
    running_until timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    key text NOT NULL,
    window_start bigint NOT NULL,
    count integer NOT NULL,
    PRIMARY KEY (key, window_start)
  )`,
  `CREATE TABLE IF NOT EXISTS schema_version (
    id integer PRIMARY KEY CHECK (id = 1),
    version text NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON rate_limits(window_start)`,
  `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS mcp_tokens_user_idx ON mcp_tokens(user_id)`,
  `CREATE INDEX IF NOT EXISTS restaurants_city_idx ON restaurants(city)`,
  `CREATE INDEX IF NOT EXISTS dishes_restaurant_idx ON dishes(restaurant_id)`,
  `CREATE INDEX IF NOT EXISTS confirmation_tokens_user_idx ON confirmation_tokens(user_id)`,
  `CREATE INDEX IF NOT EXISTS orders_user_placed_idx ON orders(user_id, placed_at DESC)`,
  `CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items(order_id)`,
  `CREATE INDEX IF NOT EXISTS group_participants_code_idx ON group_participants(group_code)`,
  `CREATE INDEX IF NOT EXISTS group_cart_items_code_idx ON group_cart_items(group_code)`,
  // Older versions stored raw edit keys (UUIDs) as participant ids. Replace them with their hashes,
  // so that keys already handed out keep working. Changes nothing once done.
  `INSERT INTO group_participants (id, group_code, display_name, diet, allergens, created_at)
    SELECT encode(sha256(convert_to(id, 'UTF8')), 'hex'), group_code, display_name, diet, allergens, created_at
    FROM group_participants WHERE length(id) = 36
    ON CONFLICT (id) DO NOTHING`,
  `UPDATE group_cart_items
    SET participant_id = encode(sha256(convert_to(participant_id, 'UTF8')), 'hex')
    WHERE length(participant_id) = 36`,
  `DELETE FROM group_participants WHERE length(id) = 36`,
];

/** Serialises first boot: concurrent `CREATE TABLE IF NOT EXISTS` can fail on Postgres. */
export const SETUP_LOCK = sql`SELECT pg_advisory_xact_lock(724001)`;

/** A hash of the statements, so that no edit to them can be forgotten here. */
const VERSION = createHash('sha256').update(STATEMENTS.join(';')).digest('hex');

const isMissingTable = (error: unknown): boolean =>
  error instanceof Error &&
  (('code' in error && error.code === '42P01') || isMissingTable(error.cause));

/** What is already set up, in one query. A warm start needs nothing else. */
export async function readSetup(
  db: Db,
): Promise<{ schemaReady: boolean; restaurants: number; dishes: number }> {
  try {
    const [row] = await db
      .select({
        version: schemaVersion.version,
        restaurants: sql<number>`(SELECT count(*)::int FROM restaurants)`,
        dishes: sql<number>`(SELECT count(*)::int FROM dishes)`,
      })
      .from(schemaVersion);
    if (row) {
      const { version, ...counts } = row;
      return { schemaReady: version === VERSION, ...counts };
    }
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
  return { schemaReady: false, restaurants: 0, dishes: 0 };
}

/** Create any missing tables and indexes, and upgrade old rows. Safe to repeat. */
export async function applySchema(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(SETUP_LOCK);
    for (const statement of STATEMENTS) await tx.execute(sql.raw(statement));
    await tx
      .insert(schemaVersion)
      .values({ id: 1, version: VERSION })
      .onConflictDoUpdate({ target: schemaVersion.id, set: { version: VERSION } });
  });
}

/** `applySchema`, unless this database already has this version. Cheap on every boot. */
export async function ensureSchema(db: Db): Promise<void> {
  if (!(await readSetup(db)).schemaReady) await applySchema(db);
}

import {
  bigint,
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

// Keep in step with the DDL in ./ensure-schema.ts.

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type GroupStatus = 'open' | 'ordered' | 'closed';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  address: text('address').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  diet: text('diet').$type<Diet>().notNull(),
  allergens: jsonb('allergens').$type<string[]>().notNull(),
  defaultBudget: integer('default_budget'),
  isEvalUser: boolean('is_eval_user').notNull().default(false),
  createdAt: createdAt(),
});

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: createdAt(),
});

export const mcpTokens = pgTable('mcp_tokens', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  tokenPrefix: text('token_prefix').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  revokedAt: ts('revoked_at'),
  lastUsedAt: ts('last_used_at'),
  createdAt: createdAt(),
});

export const restaurants = pgTable('restaurants', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  cuisine: text('cuisine').notNull(),
  /** Raw and untrusted. Only leaves this package through `toPublicRestaurant`. */
  description: text('description').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  rating: doublePrecision('rating').notNull(),
  /** Informational: it conflicts with `isOpen` in the dataset and is never enforced. */
  openHours: text('open_hours').notNull(),
  isOpen: boolean('is_open').notNull(),
  priceBand: integer('price_band').notNull(),
});

export const dishes = pgTable('dishes', {
  id: text('id').primaryKey(),
  restaurantId: text('restaurant_id').notNull().references(() => restaurants.id),
  name: text('name').notNull(),
  vegType: text('veg_type').$type<VegType>().notNull(),
  jainFriendly: boolean('jain_friendly').notNull(),
  spiceLevel: integer('spice_level').notNull(),
  allergens: jsonb('allergens').$type<string[]>().notNull(),
  price: integer('price').notNull(),
  prepMinutes: integer('prep_minutes').notNull(),
  rating: doublePrecision('rating').notNull(),
});

export const groupSessions = pgTable('group_sessions', {
  code: text('code').primaryKey(),
  hostUserId: text('host_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Set only when the host pins a restaurant; otherwise the first item decides. */
  restaurantId: text('restaurant_id').references(() => restaurants.id),
  status: text('status').$type<GroupStatus>().notNull(),
  title: text('title').notNull(),
  createdAt: createdAt(),
});

export const carts = pgTable('carts', {
  userId: text('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  restaurantId: text('restaurant_id').references(() => restaurants.id),
  maxTotal: integer('max_total'),
  /** Allergies stated for this cart, on top of the profile's. */
  excludeAllergens: jsonb('exclude_allergens').$type<string[]>().notNull().default([]),
  /** Set when the cart came from a group, so each dish is checked against whoever ordered it. */
  groupCode: text('group_code').references(() => groupSessions.code, { onDelete: 'set null' }),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const cartItems = pgTable(
  'cart_items',
  {
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    dishId: text('dish_id').notNull().references(() => dishes.id),
    quantity: integer('quantity').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.dishId] })],
);

export const confirmationTokens = pgTable('confirmation_tokens', {
  /** SHA-256 of the confirmation id. The raw id is never stored. */
  token: text('token').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  phase: text('phase').$type<'preview' | 'reconfirm'>().notNull(),
  cartHash: text('cart_hash').notNull(),
  acknowledgeOverBudget: boolean('acknowledge_over_budget').notNull().default(false),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  invalidatedAt: ts('invalidated_at'),
  createdAt: createdAt(),
});

export const orders = pgTable('orders', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  restaurantId: text('restaurant_id').notNull().references(() => restaurants.id),
  /** Stored as PLACED or CANCELLED. The live status is derived: see `computeOrderStatus`. */
  status: text('status').$type<OrderStatus>().notNull(),
  total: integer('total').notNull(),
  deliveryAddress: text('delivery_address').notNull(),
  etaMinutes: integer('eta_minutes').notNull(),
  placedAt: ts('placed_at').notNull(),
  cancelledAt: ts('cancelled_at'),
  groupCode: text('group_code'),
});

export const orderItems = pgTable('order_items', {
  id: text('id').primaryKey(),
  orderId: text('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  dishId: text('dish_id').notNull().references(() => dishes.id),
  dishName: text('dish_name').notNull(),
  unitPrice: integer('unit_price').notNull(),
  quantity: integer('quantity').notNull(),
});

export const groupParticipants = pgTable('group_participants', {
  /** SHA-256 of this person's edit key. The raw key is never stored. */
  id: text('id').primaryKey(),
  groupCode: text('group_code')
    .notNull()
    .references(() => groupSessions.code, { onDelete: 'cascade' }),
  displayName: text('display_name').notNull(),
  diet: text('diet').$type<Diet>().notNull(),
  allergens: jsonb('allergens').$type<string[]>().notNull(),
  createdAt: createdAt(),
});

export const groupCartItems = pgTable('group_cart_items', {
  id: text('id').primaryKey(),
  groupCode: text('group_code')
    .notNull()
    .references(() => groupSessions.code, { onDelete: 'cascade' }),
  participantId: text('participant_id')
    .notNull()
    .references(() => groupParticipants.id, { onDelete: 'cascade' }),
  dishId: text('dish_id').notNull().references(() => dishes.id),
  quantity: integer('quantity').notNull(),
  warnings: jsonb('warnings').$type<string[]>().notNull(),
  createdAt: createdAt(),
});

/** One chat per user. Messages are JSON text: unlike jsonb, it can hold any character a model emits. */
export const chatConversations = pgTable('chat_conversations', {
  userId: text('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  modelMessages: text('model_messages').notNull().default('[]'),
  displayMessages: text('display_messages').notNull().default('[]'),
  lastOrderId: text('last_order_id'),
  /** Set while a reply is being written. The exact value identifies the reply that holds the lease. */
  runningUntil: ts('running_until'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const rateLimits = pgTable(
  'rate_limits',
  {
    key: text('key').notNull(),
    /** Epoch milliseconds. */
    windowStart: bigint('window_start', { mode: 'number' }).notNull(),
    count: integer('count').notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

/** A single row: which version of the DDL this database has. */
export const schemaVersion = pgTable('schema_version', {
  id: integer('id').primaryKey(),
  version: text('version').notNull(),
});

export type UserRow = typeof users.$inferSelect;
export type RestaurantRow = typeof restaurants.$inferSelect;
export type DishRow = typeof dishes.$inferSelect;
export type CartRow = typeof carts.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
export type OrderItemRow = typeof orderItems.$inferSelect;
export type GroupSessionRow = typeof groupSessions.$inferSelect;
export type GroupParticipantRow = typeof groupParticipants.$inferSelect;

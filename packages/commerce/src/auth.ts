import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { DbConfirmationStore } from './confirmation-store.js';
import type { Db } from './db/client.js';
import { mcpTokens, sessions, users, type Diet, type UserRow } from './db/schema.js';
import { CommerceError, invalid } from './errors.js';
import { CITY_CENTERS, type Coordinates } from './geo.js';
import {
  optionalAmount,
  requireAllergens,
  requireCity,
  requireDiet,
  requireText,
} from './validation.js';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LAST_USED_RESOLUTION_MS = 60_000;

/** A user without credentials. Safe to return to that user. */
export type User = Omit<UserRow, 'passwordHash'>;

export function toUser({ passwordHash: _, ...user }: UserRow): User {
  return user;
}

const SCRYPT = { N: 16_384, r: 8, p: 1 };
const KEY_LENGTH = 32;
const UNUSABLE_PASSWORD = '!';

const scrypt = (password: string, salt: Buffer, length: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => {
    scryptCallback(password, salt, length, options, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });

/** `scrypt$N$r$p$salt$hash`, with a random salt per password. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, SCRYPT);
  const { N, r, p } = SCRYPT;
  return ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, N, r, p, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const options = { N: Number(N), r: Number(r), p: Number(p) };
  const actual = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, options);
  return timingSafeEqual(actual, expected);
}

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

const newToken = (prefix: string): string => prefix + randomBytes(32).toString('base64url');

export interface ProfileInput {
  name?: string;
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: Diet;
  allergens?: string[];
  defaultBudget?: number | null;
}

export interface SignupInput extends ProfileInput {
  email: string;
  password: string;
}

export interface EvalUserInput {
  diet: Diet;
  allergens: string[];
  city: string;
  budget?: number | null;
}

export interface McpTokenInfo {
  id: string;
  label: string;
  tokenPrefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

function readCoordinates(input: ProfileInput): Coordinates | null {
  const { lat, lng } = input;
  if (lat === undefined && lng === undefined) return null;
  const inRange = (n: unknown, limit: number) => typeof n === 'number' && Math.abs(n) <= limit;
  if (!inRange(lat, 90) || !inRange(lng, 180)) {
    throw invalid('lat and lng must be given together and be valid coordinates.');
  }
  return { lat: lat!, lng: lng! };
}

/** Validate the fields that are present. A new city recentres the user unless coordinates are given. */
function readProfile(input: ProfileInput): Partial<UserRow> {
  const out: Partial<UserRow> = {};
  if (input.name !== undefined) out.name = requireText(input.name, 'name', 100);
  if (input.address !== undefined) out.address = requireText(input.address, 'address', 300);
  if (input.diet !== undefined) out.diet = requireDiet(input.diet);
  if (input.allergens !== undefined) out.allergens = requireAllergens(input.allergens);
  if (input.defaultBudget !== undefined) {
    out.defaultBudget = optionalAmount(input.defaultBudget, 'defaultBudget');
  }
  if (input.city !== undefined) {
    const city = requireCity(input.city);
    Object.assign(out, { city, ...CITY_CENTERS[city] });
  }
  return Object.assign(out, readCoordinates(input));
}

export function createAuthService(db: Db, now: () => number = Date.now) {
  // Compared against when the email is unknown, so response time does not reveal accounts.
  let decoyHash: Promise<string> | undefined;

  async function startSession(userId: string) {
    const sessionToken = newToken('hj_sess_');
    const expiresAt = new Date(now() + SESSION_TTL_MS);
    await db.insert(sessions).values({
      id: randomUUID(),
      userId,
      tokenHash: hashToken(sessionToken),
      expiresAt,
      createdAt: new Date(now()),
    });
    return { sessionToken, expiresAt };
  }

  async function insertUser(values: typeof users.$inferInsert): Promise<User> {
    const [row] = await db
      .insert(users)
      .values(values)
      .onConflictDoNothing({ target: users.email })
      .returning();
    if (!row) throw new CommerceError('EMAIL_TAKEN', 'An account with this email already exists.');
    return toUser(row);
  }

  async function insertMcpToken(userId: string, label: string, prefix: 'hj_live_' | 'hj_eval_') {
    const token = newToken(prefix);
    const info: McpTokenInfo = {
      id: randomUUID(),
      label,
      tokenPrefix: token.slice(0, prefix.length + 4),
      createdAt: new Date(now()),
      lastUsedAt: null,
      revokedAt: null,
    };
    await db.insert(mcpTokens).values({ ...info, userId, tokenHash: hashToken(token) });
    return { ...info, token };
  }

  return {
    /** Without a diet the profile starts as `veg`, the safer default. */
    async signup(input: SignupInput) {
      const email = normalizeEmail(input.email);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        throw invalid('Enter a valid email address.');
      }
      const { password } = input;
      if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
        throw invalid('password must be 8 to 200 characters.');
      }
      const profile = readProfile({ ...input, city: input.city ?? 'Bengaluru' });
      const user = await insertUser({
        name: email.split('@')[0]!,
        address: '',
        diet: 'veg',
        allergens: [],
        ...(profile as Pick<UserRow, 'city' | 'lat' | 'lng'>),
        id: randomUUID(),
        email,
        passwordHash: await hashPassword(password),
        createdAt: new Date(now()),
      });
      return { user, ...(await startSession(user.id)) };
    },

    async login(input: { email: string; password: string }) {
      const [row] = await db
        .select()
        .from(users)
        .where(eq(users.email, normalizeEmail(input.email)));
      const hash = row?.passwordHash ?? (await (decoyHash ??= hashPassword(randomUUID())));
      const ok = await verifyPassword(String(input.password ?? ''), hash);
      if (!row || !ok) {
        throw new CommerceError('INVALID_CREDENTIALS', 'The email or password is incorrect.');
      }
      return { user: toUser(row), ...(await startSession(row.id)) };
    },

    async logout(sessionToken: string): Promise<void> {
      await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(sessionToken)));
    },

    async getUserBySessionToken(sessionToken: string | null | undefined): Promise<User | null> {
      if (!sessionToken) return null;
      const [row] = await db
        .select({ user: users })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(
          and(
            eq(sessions.tokenHash, hashToken(sessionToken)),
            gt(sessions.expiresAt, new Date(now())),
          ),
        );
      return row ? toUser(row.user) : null;
    },

    async updateUserProfile(userId: string, input: ProfileInput): Promise<User> {
      const changes = readProfile(input);
      return db.transaction(async (tx) => {
        const [row] = Object.keys(changes).length
          ? await tx.update(users).set(changes).where(eq(users.id, userId)).returning()
          : await tx.select().from(users).where(eq(users.id, userId));
        if (!row) throw new CommerceError('USER_NOT_FOUND', 'This user does not exist.');
        await new DbConfirmationStore(tx, now).invalidateForUser(userId);
        return toUser(row);
      });
    },

    /** The raw token is returned once and never stored. */
    async createMcpToken(userId: string, label = 'MCP client') {
      return insertMcpToken(userId, requireText(label, 'label', 80), 'hj_live_');
    },

    async listMcpTokens(userId: string): Promise<McpTokenInfo[]> {
      return db
        .select({
          id: mcpTokens.id,
          label: mcpTokens.label,
          tokenPrefix: mcpTokens.tokenPrefix,
          createdAt: mcpTokens.createdAt,
          lastUsedAt: mcpTokens.lastUsedAt,
          revokedAt: mcpTokens.revokedAt,
        })
        .from(mcpTokens)
        .where(eq(mcpTokens.userId, userId))
        .orderBy(desc(mcpTokens.createdAt));
    },

    async revokeMcpToken(userId: string, tokenId: string): Promise<void> {
      const [row] = await db
        .select({ revokedAt: mcpTokens.revokedAt })
        .from(mcpTokens)
        .where(and(eq(mcpTokens.id, tokenId), eq(mcpTokens.userId, userId)));
      if (!row) throw new CommerceError('TOKEN_NOT_FOUND', 'This token does not exist.');
      await db
        .update(mcpTokens)
        .set({ revokedAt: new Date(now()) })
        .where(and(eq(mcpTokens.id, tokenId), isNull(mcpTokens.revokedAt)));
    },

    async getUserByMcpToken(token: string | null | undefined): Promise<User | null> {
      if (!token) return null;
      const [row] = await db
        .select({ user: users, id: mcpTokens.id, lastUsedAt: mcpTokens.lastUsedAt })
        .from(mcpTokens)
        .innerJoin(users, eq(users.id, mcpTokens.userId))
        .where(and(eq(mcpTokens.tokenHash, hashToken(token)), isNull(mcpTokens.revokedAt)));
      if (!row) return null;
      if (!row.lastUsedAt || now() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
        await db
          .update(mcpTokens)
          .set({ lastUsedAt: new Date(now()) })
          .where(eq(mcpTokens.id, row.id));
      }
      return toUser(row.user);
    },

    /** A fresh, isolated user with a delivery address, for `POST /api/eval/token`. */
    async createEvalUserAndToken(input: EvalUserInput): Promise<{ user: User; token: string }> {
      const diet = requireDiet(input.diet);
      const allergens = requireAllergens(input.allergens);
      const city = requireCity(input.city);
      const defaultBudget = optionalAmount(input.budget, 'budget');
      const id = randomUUID();
      const user = await insertUser({
        id,
        email: `eval-${id}@eval.invalid`,
        passwordHash: UNUSABLE_PASSWORD,
        name: 'Eval User',
        city,
        address: `1 Test Street, ${city}`,
        ...CITY_CENTERS[city],
        diet,
        allergens,
        defaultBudget,
        isEvalUser: true,
        createdAt: new Date(now()),
      });
      const { token } = await insertMcpToken(id, 'eval', 'hj_eval_');
      return { user, token };
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;

function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

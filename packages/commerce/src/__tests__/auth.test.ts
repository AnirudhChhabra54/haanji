import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CITY_CENTERS,
  DIETS,
  SESSION_TTL_MS,
  hashPassword,
  mcpTokens,
  sessions,
  users,
  verifyPassword,
} from '../index.js';
import { createHarness, refusal, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.service.close());

const password = 'correct horse';

it('hashes passwords with scrypt and a random salt', async () => {
  const [a, b] = [await hashPassword(password), await hashPassword(password)];
  expect(a).toMatch(/^scrypt\$16384\$8\$1\$/);
  expect(a).not.toBe(b);
  expect(await verifyPassword(password, a)).toBe(true);
  expect(await verifyPassword('wrong', a)).toBe(false);
  expect(await verifyPassword(password, '!')).toBe(false);
});

describe('accounts', () => {
  it('signs up with a full profile, logs in and logs out', async () => {
    const { user, sessionToken } = await h.service.auth.signup({
      email: ' Asha@Example.com ',
      password,
      name: 'Asha',
      diet: 'eggetarian',
      allergens: ['Milk', 'none'],
      city: 'bangalore',
      address: '1 Church Street',
      defaultBudget: 499.9,
    });
    expect(user).toMatchObject({
      email: 'asha@example.com',
      diet: 'eggetarian',
      allergens: ['milk'],
      city: 'Bengaluru',
      defaultBudget: 499,
      isEvalUser: false,
      ...CITY_CENTERS.Bengaluru,
    });
    expect(user).not.toHaveProperty('passwordHash');
    expect((await h.service.auth.getUserBySessionToken(sessionToken))?.id).toBe(user.id);

    const login = await h.service.auth.login({ email: 'ASHA@example.com', password });
    expect(login.user.id).toBe(user.id);
    await h.service.auth.logout(sessionToken);
    expect(await h.service.auth.getUserBySessionToken(sessionToken)).toBeNull();
    expect(await h.service.auth.getUserBySessionToken(login.sessionToken)).not.toBeNull();
    await refusal(
      h.service.auth.signup({ email: 'asha@example.com', password }),
      'EMAIL_TAKEN',
    );
  });

  it('needs only an email and password, and defaults to veg', async () => {
    const { user } = await h.service.auth.signup({ email: 'min@example.com', password });
    expect(user).toMatchObject({ diet: 'veg', allergens: [], address: '', defaultBudget: null });
  });

  it('gives the same error for a wrong password and an unknown email', async () => {
    const { email } = await h.newUser();
    const wrong = await refusal(h.service.auth.login({ email, password: 'x' }), 'INVALID_CREDENTIALS');
    const unknown = await refusal(
      h.service.auth.login({ email: 'nobody@example.com', password }),
      'INVALID_CREDENTIALS',
    );
    expect(wrong.message).toBe(unknown.message);
  });

  it.each([
    [{ email: 'bad' }],
    [{ password: 'short' }],
    [{ diet: 'vegan' as never }],
    [{ city: 'Paris' }],
    [{ defaultBudget: -1 }],
    [{ allergens: 'milk' as never }],
    [{ lat: 12 }],
  ])('rejects %j', async (bad) => {
    await refusal(
      h.service.auth.signup({ email: 'ok@example.com', password, ...bad }),
      'VALIDATION_ERROR',
    );
  });

  it('updates a profile and recentres on a new city', async () => {
    const user = await h.newUser({ lat: 13, lng: 77.6 });
    const same = await h.service.auth.updateUserProfile(user.id, { diet: 'jain' });
    expect(same).toMatchObject({ diet: 'jain', lat: 13, address: '12 MG Road' });
    const moved = await h.service.auth.updateUserProfile(user.id, { city: 'Pune' });
    expect(moved).toMatchObject({ city: 'Pune', ...CITY_CENTERS.Pune });
  });

  it('expires sessions', async () => {
    const { sessionToken } = await h.service.auth.signup({ email: 'exp@example.com', password });
    h.clock.advance(SESSION_TTL_MS / 1000);
    expect(await h.service.auth.getUserBySessionToken(sessionToken)).toBeNull();
  });
});

describe('MCP tokens', () => {
  it('creates, lists, uses and revokes', async () => {
    const [user, stranger] = [await h.newUser(), await h.newUser()];
    const { token, id } = await h.service.auth.createMcpToken(user.id, 'Laptop');
    expect(token).toMatch(/^hj_live_.{43}$/);
    expect((await h.service.auth.getUserByMcpToken(token))?.id).toBe(user.id);

    const [listed] = await h.service.auth.listMcpTokens(user.id);
    expect(listed).toMatchObject({ id, label: 'Laptop', revokedAt: null });
    expect(listed!.lastUsedAt).not.toBeNull();
    expect(token.startsWith(listed!.tokenPrefix)).toBe(true);
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(listed).not.toHaveProperty('tokenHash');

    await refusal(h.service.auth.revokeMcpToken(stranger.id, id), 'TOKEN_NOT_FOUND');
    expect(await h.service.auth.getUserByMcpToken(token)).not.toBeNull();
    await h.service.auth.revokeMcpToken(user.id, id);
    expect(await h.service.auth.getUserByMcpToken(token)).toBeNull();
    expect(await h.service.auth.getUserByMcpToken('hj_live_nope')).toBeNull();
    expect(await h.service.auth.getUserByMcpToken(undefined)).toBeNull();
  });

  it('stores no raw tokens or passwords', async () => {
    const { user, sessionToken } = await h.service.auth.signup({ email: 'raw@example.com', password });
    const { token } = await h.service.auth.createMcpToken(user.id);
    const stored = JSON.stringify([
      await h.service.db.select().from(users).where(eq(users.id, user.id)),
      await h.service.db.select().from(sessions).where(eq(sessions.userId, user.id)),
      await h.service.db.select().from(mcpTokens).where(eq(mcpTokens.userId, user.id)),
    ]);
    for (const secret of [password, sessionToken, token]) expect(stored).not.toContain(secret);
  });
});

describe('eval tokens', () => {
  it.each(DIETS)('creates a fresh %s user who can order straight away', async (diet) => {
    const input = { diet, allergens: ['sesame'], city: 'Bengaluru', budget: 1000 };
    const one = await h.service.auth.createEvalUserAndToken(input);
    const two = await h.service.auth.createEvalUserAndToken(input);
    expect(one.token).toMatch(/^hj_eval_/);
    expect(one.user.id).not.toBe(two.user.id);
    const user = (await h.service.auth.getUserByMcpToken(one.token))!;
    expect(user).toMatchObject({ diet, isEvalUser: true, defaultBudget: 1000 });
    await h.service.addToCart(user, { dishId: 'D0003' });
    const result = await h.service.placeOrder(user, await h.service.previewOrder(user));
    expect(result.status).toBe('placed');
    expect((await h.service.viewCart(two.user)).items).toEqual([]);
  });

  it('accepts a missing or null budget and rejects bad input', async () => {
    const base = { diet: 'veg' as const, allergens: [], city: 'Delhi' };
    const { user } = await h.service.auth.createEvalUserAndToken({ ...base, budget: null });
    expect(user.defaultBudget).toBeNull();
    for (const bad of [{ diet: 'vegan' }, { city: 'Oz' }, { budget: '5' }, { allergens: null }]) {
      await refusal(
        h.service.auth.createEvalUserAndToken({ ...base, ...bad } as never),
        'VALIDATION_ERROR',
      );
    }
  });

  it('cannot log in with a password', async () => {
    const { user } = await h.service.auth.createEvalUserAndToken({
      diet: 'veg',
      allergens: [],
      city: 'Delhi',
    });
    await refusal(h.service.auth.login({ email: user.email, password: '!' }), 'INVALID_CREDENTIALS');
  });
});

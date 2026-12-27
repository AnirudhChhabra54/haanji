import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ensureSchema,
  groupCartItems,
  groupParticipants,
  hashToken,
  isEditKeyFor,
  schemaVersion,
} from '../index.js';
import { createHarness, refusal, setOpen, type Harness } from './helpers.js';

// In R001: D0001 veg (not jain), D0002 nonveg, D0003 jain-friendly with gluten and tree nuts.
let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.service.close());

async function vegHostWithNonvegFriend() {
  const host = await h.newUser({ diet: 'veg', name: 'Asha' });
  const { group, participantId } = await h.service.groups.createGroupSession(host, { title: 'Lunch' });
  h.clock.advance(1);
  const friend = await h.service.groups.joinGroupParticipant(group.code, {
    displayName: 'Ravi',
    diet: 'nonveg',
    allergens: ['wheat'],
  });
  return { host, code: group.code, hostPid: participantId, friendPid: friend.participantId };
}

async function convertedCart() {
  const g = await vegHostWithNonvegFriend();
  await h.service.groups.addGroupItem(g.code, { participantId: g.hostPid, dishId: 'D0001' });
  await h.service.groups.addGroupItem(g.code, { participantId: g.friendPid, dishId: 'D0001' });
  await h.service.groups.addGroupItem(g.code, { participantId: g.friendPid, dishId: 'D0002' });
  const cart = await h.service.groups.convertGroupToHostCart(g.host, g.code);
  return { ...g, cart };
}

describe('group items', () => {
  it("applies each friend's own diet and allergens", async () => {
    const { code, hostPid, friendPid } = await vegHostWithNonvegFriend();
    const add = (participantId: string, dishId: string) =>
      h.service.groups.addGroupItem(code, { participantId, dishId });
    await refusal(add(hostPid, 'D0002'), 'DIET_CONFLICT');
    await add(friendPid, 'D0002');
    const error = await refusal(add(friendPid, 'D0003'), 'ALLERGEN_CONFLICT');
    expect(error.details.participantName).toBe('Ravi');
    const group = await add(hostPid, 'D0003');
    expect(group.items).toHaveLength(2);
    expect(group.total).toBe(286 + 343);
    expect(group.participants.map((p) => [p.name, p.subtotal])).toEqual([
      ['Asha', 343],
      ['Ravi', 286],
    ]);
  });

  it('keeps unverified-allergen warnings on the item', async () => {
    const { code } = await vegHostWithNonvegFriend();
    const { participantId } = await h.service.groups.joinGroupParticipant(code, {
      displayName: 'Meera',
      diet: 'jain',
      allergens: ['sesame'],
    });
    await refusal(
      h.service.groups.addGroupItem(code, { participantId, dishId: 'D0001' }),
      'DIET_CONFLICT',
    );
    const group = await h.service.groups.addGroupItem(code, { participantId, dishId: 'D0003' });
    expect(group.items[0]!.warnings[0]).toContain('not listed / unverified');
  });

  it('allows one open restaurant', async () => {
    const { host, code, hostPid } = await vegHostWithNonvegFriend();
    const vegDish = async (id: string) => (await h.menu(id)).find((d) => d.vegType === 'veg')!.id;
    const add = (dishId: string) =>
      h.service.groups.addGroupItem(code, { participantId: hostPid, dishId });
    await refusal(add(await vegDish('R013')), 'RESTAURANT_CLOSED');
    await add('D0001');
    await refusal(add(await vegDish('R007')), 'CART_RESTAURANT_CONFLICT');
    await refusal(
      h.service.groups.createGroupSession(host, { restaurantId: 'R013' }),
      'RESTAURANT_CLOSED',
    );
  });

  it('lets people remove only their own items', async () => {
    const { code, hostPid, friendPid } = await vegHostWithNonvegFriend();
    const group = await h.service.groups.addGroupItem(code, {
      participantId: friendPid,
      dishId: 'D0002',
    });
    const itemId = group.items[0]!.id;
    await refusal(
      h.service.groups.removeGroupItem(code, { participantId: hostPid, itemId }),
      'ITEM_NOT_IN_CART',
    );
    const after = await h.service.groups.removeGroupItem(code, { participantId: friendPid, itemId });
    expect(after.items).toEqual([]);
  });

  it('rejects unknown groups, strangers and bad diets', async () => {
    const { code } = await vegHostWithNonvegFriend();
    await refusal(h.service.groups.getGroupSession('NOPE'), 'GROUP_NOT_FOUND');
    await refusal(
      h.service.groups.addGroupItem(code, { participantId: 'x', dishId: 'D0001' }),
      'GROUP_EDIT_FORBIDDEN',
    );
    await refusal(
      h.service.groups.joinGroupParticipant(code, { displayName: 'X', diet: 'vegan' as never }),
      'VALIDATION_ERROR',
    );
  });
});

describe('edit keys', () => {
  const rows = (code: string) =>
    h.service.db.select().from(groupParticipants).where(eq(groupParticipants.groupCode, code));

  it('stores only a SHA-256 hash, which does not work as a key', async () => {
    const { code, hostPid, friendPid } = await vegHostWithNonvegFriend();
    const stored = await rows(code);
    expect(stored.map((p) => p.id).sort()).toEqual([hashToken(hostPid), hashToken(friendPid)].sort());
    expect(JSON.stringify(stored)).not.toContain(friendPid);
    const friend = { id: hashToken(friendPid) };
    expect(isEditKeyFor(friendPid, friend)).toBe(true);
    expect(isEditKeyFor(hostPid, friend)).toBe(false);
    await refusal(
      h.service.groups.addGroupItem(code, { participantId: friend.id, dishId: 'D0001' }),
      'GROUP_EDIT_FORBIDDEN',
    );
  });

  it('accepts a host account instead of a key, but no other account', async () => {
    const { host, code, hostPid } = await vegHostWithNonvegFriend();
    const group = await h.service.groups.addGroupItem(code, { hostUserId: host.id, dishId: 'D0001' });
    expect(group.items[0]!.participantId).toBe(hashToken(hostPid));
    const stranger = await h.newUser();
    await refusal(
      h.service.groups.addGroupItem(code, { hostUserId: stranger.id, dishId: 'D0001' }),
      'GROUP_EDIT_FORBIDDEN',
    );
  });

  it('hashes raw keys left by older versions, and those keys keep working', async () => {
    const { code } = await vegHostWithNonvegFriend();
    const { db } = h.service;
    const key = crypto.randomUUID();
    const person = { groupCode: code, displayName: 'Old', diet: 'veg' as const, allergens: [] };
    await db.insert(groupParticipants).values({ id: key, ...person });
    await db.insert(groupCartItems).values({
      id: crypto.randomUUID(),
      groupCode: code,
      participantId: key,
      dishId: 'D0001',
      quantity: 1,
      warnings: [],
    });
    // A database from before schema versions were recorded.
    await db.delete(schemaVersion);
    await ensureSchema(db);
    await ensureSchema(db);
    expect((await rows(code)).map((p) => p.id)).toContain(hashToken(key));
    expect(JSON.stringify(await rows(code))).not.toContain(key);
    const [item] = (await h.service.groups.getGroupSession(code)).items;
    expect(item!.participantId).toBe(hashToken(key));
    const after = await h.service.groups.removeGroupItem(code, { participantId: key, itemId: item!.id });
    expect(after.items).toEqual([]);
  });
});

describe('ordering for the group', () => {
  it('lets only the host convert, and only into an empty cart', async () => {
    const { host, code, hostPid } = await vegHostWithNonvegFriend();
    await refusal(h.service.groups.convertGroupToHostCart(host, code), 'EMPTY_CART');
    await h.service.groups.addGroupItem(code, { participantId: hostPid, dishId: 'D0001' });
    await refusal(
      h.service.groups.convertGroupToHostCart(await h.newUser(), code),
      'GROUP_HOST_ONLY',
    );
    await h.service.addToCart(host, { dishId: 'D0003' });
    await refusal(h.service.groups.convertGroupToHostCart(host, code), 'CART_NOT_EMPTY');
    expect((await h.service.viewCart(host)).items.map((i) => i.dishId)).toEqual(['D0003']);
  });

  it("places a veg host's order containing a friend's chicken", async () => {
    const { host, code, cart } = await convertedCart();
    expect(cart.items.map((i) => [i.dishId, i.quantity])).toEqual([
      ['D0001', 2],
      ['D0002', 1],
    ]);
    expect(cart.blockers).toEqual([]);
    const result = await h.service.placeOrder(host, await h.service.previewOrder(host));
    expect(result).toMatchObject({ status: 'placed', order: { groupCode: code, total: 972 } });
    expect((await h.service.groups.getGroupSession(code)).status).toBe('ordered');
    await refusal(h.service.groups.convertGroupToHostCart(host, code), 'GROUP_NOT_OPEN');
  });

  it("applies the host's own diet to anything beyond the group's picks", async () => {
    const { host } = await convertedCart();
    await refusal(h.service.addToCart(host, { dishId: 'D0002' }), 'DIET_CONFLICT');
    const other = (await h.menu('R001')).find((d) => d.vegType === 'nonveg' && d.id !== 'D0002')!;
    await refusal(h.service.addToCart(host, { dishId: other.id }), 'DIET_CONFLICT');
  });

  it('locks the group after conversion and reopens it when the cart is cleared', async () => {
    const { host, code, friendPid } = await convertedCart();
    const add = () =>
      h.service.groups.addGroupItem(code, { participantId: friendPid, dishId: 'D0002' });
    await refusal(add(), 'GROUP_NOT_OPEN');
    await h.service.clearCart(host);
    expect((await add()).items).toHaveLength(3);
    // The cart no longer belongs to the group.
    await refusal(h.service.addToCart(host, { dishId: 'D0002' }), 'DIET_CONFLICT');
  });

  it('refuses to convert when the restaurant has closed', async () => {
    const { host, code, hostPid } = await vegHostWithNonvegFriend();
    await h.service.groups.addGroupItem(code, { participantId: hostPid, dishId: 'D0001' });
    await setOpen(h, 'R001', false);
    await refusal(h.service.groups.convertGroupToHostCart(host, code), 'RESTAURANT_CLOSED');
    await setOpen(h, 'R001', true);
  });
});

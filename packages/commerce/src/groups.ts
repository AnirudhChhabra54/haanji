import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { GuardEngine } from '@haanji/guard';
import { and, asc, eq } from 'drizzle-orm';
import { hashToken, type User } from './auth.js';
import {
  loadCart,
  loadUser,
  lockUser,
  maxPrep,
  sumLines,
  toSnapshot,
  type CartLine,
  type UserRef,
} from './cart.js';
import { requireDish, requireRestaurant, toPublicRestaurant, type PublicRestaurant } from './catalog.js';
import type { DbConfirmationStore } from './confirmation-store.js';
import type { Db } from './db/client.js';
import {
  cartItems,
  carts,
  dishes,
  groupCartItems,
  groupParticipants,
  groupSessions,
  type Diet,
  type DishRow,
  type GroupParticipantRow,
  type GroupSessionRow,
  type GroupStatus,
} from './db/schema.js';
import { CommerceError, fromDecision } from './errors.js';
import { toGuardItem } from './food-policy.js';
import { computeEtaMinutes } from './geo.js';
import type { CartView } from './service.js';
import { requireAllergens, requireDiet, requireQuantity, requireText } from './validation.js';

export interface GroupItemView {
  id: string;
  participantId: string;
  dishId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  warnings: string[];
}

export interface GroupView {
  code: string;
  title: string;
  status: GroupStatus;
  hostName: string;
  restaurant: PublicRestaurant | null;
  participants: {
    /** SHA-256 of the person's edit key. It does not work as a key itself. */
    id: string;
    name: string;
    diet: Diet;
    allergens: string[];
    subtotal: number;
  }[];
  items: GroupItemView[];
  total: number;
  /** To the host's address. */
  etaMinutes: number | null;
}

/**
 * Who is changing dishes: the raw edit key that joining returned as `participantId`, or the host's
 * signed-in account, which needs no key.
 */
export type GroupActor = { participantId: string } | { hostUserId: string };

/** Whether `key` is the edit key behind a participant's stored hash. */
export const isEditKeyFor = (key: string, participant: { id: string }): boolean => {
  const actual = Buffer.from(hashToken(key));
  const stored = Buffer.from(participant.id);
  return actual.length === stored.length && timingSafeEqual(actual, stored);
};

/** Only the hash is stored, as the participant's id. The raw key is returned once. */
function newEditKey(): { key: string; id: string } {
  const key = randomUUID();
  return { key, id: hashToken(key) };
}

type GuardFor = (tx: Db, at: number) => { store: DbConfirmationStore; engine: GuardEngine };

// No 0/O or 1/I, so codes can be read aloud.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PARTICIPANTS = 30;

const newCode = (): string =>
  Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');

interface GroupLine {
  item: typeof groupCartItems.$inferSelect;
  dish: DishRow;
}

export function createGroupService(
  db: Db,
  now: () => number,
  guardFor: GuardFor,
  viewCart: (tx: Db, user: User) => Promise<CartView>,
) {
  /** `lock` serialises changes to one group. */
  async function requireGroup(tx: Db, code: string, lock = false): Promise<GroupSessionRow> {
    const query = tx
      .select()
      .from(groupSessions)
      .where(eq(groupSessions.code, String(code).trim().toUpperCase()));
    const [group] = lock ? await query.for('update') : await query;
    if (!group) throw new CommerceError('GROUP_NOT_FOUND', 'This group order does not exist.');
    return group;
  }

  async function requireOpenGroup(tx: Db, code: string): Promise<GroupSessionRow> {
    const group = await requireGroup(tx, code, true);
    if (group.status !== 'open') {
      throw new CommerceError('GROUP_NOT_OPEN', 'This group order is no longer taking changes.');
    }
    return group;
  }

  const loadLines = (tx: Db, code: string): Promise<GroupLine[]> =>
    tx
      .select({ item: groupCartItems, dish: dishes })
      .from(groupCartItems)
      .innerJoin(dishes, eq(dishes.id, groupCartItems.dishId))
      .where(eq(groupCartItems.groupCode, code))
      .orderBy(asc(groupCartItems.createdAt), asc(groupCartItems.id));

  const loadParticipants = (tx: Db, code: string): Promise<GroupParticipantRow[]> =>
    tx
      .select()
      .from(groupParticipants)
      .where(eq(groupParticipants.groupCode, code))
      .orderBy(asc(groupParticipants.createdAt), asc(groupParticipants.id));

  /** People are in joining order, so the host is the first. */
  function requireActor(
    group: GroupSessionRow,
    people: GroupParticipantRow[],
    actor: GroupActor,
  ): GroupParticipantRow {
    const person =
      'hostUserId' in actor
        ? group.hostUserId === actor.hostUserId && people[0]
        : people.find((p) => isEditKeyFor(actor.participantId, p));
    if (!person) {
      throw new CommerceError('GROUP_EDIT_FORBIDDEN', 'This is not a valid key for this group order.', {
        remediation: 'Join the group order to add your own dishes.',
      });
    }
    return person;
  }

  const toCartLine = ({ item, dish }: GroupLine): CartLine => ({ dish, quantity: item.quantity });

  /** Judge one friend's line by that friend's own diet and allergens. */
  async function judge(
    engine: GuardEngine,
    host: User,
    restaurant: Awaited<ReturnType<typeof requireRestaurant>>,
    participant: GroupParticipantRow,
    line: CartLine,
    others: GroupLine[],
  ) {
    const guardLine = (l: CartLine) => ({ item: toGuardItem(l.dish), quantity: l.quantity });
    const decision = await engine.evaluateParticipantAdd({
      participant: {
        userId: participant.id,
        attributes: { diet: participant.diet, allergens: participant.allergens },
      },
      cart: toSnapshot(host, restaurant, [...others.map(toCartLine), line], null),
      candidate: guardLine(line),
      participantLines: others
        .filter((o) => o.item.participantId === participant.id)
        .map((o) => guardLine(toCartLine(o))),
    });
    if (!decision.allowed) {
      throw fromDecision(decision, {
        participantId: participant.id,
        participantName: participant.displayName,
      });
    }
    return decision;
  }

  async function view(tx: Db, code: string): Promise<GroupView> {
    const group = await requireGroup(tx, code);
    const host = await loadUser(tx, { id: group.hostUserId });
    const lines = await loadLines(tx, group.code);
    const people = await loadParticipants(tx, group.code);
    const restaurantId = group.restaurantId ?? lines[0]?.dish.restaurantId;
    const restaurant = restaurantId ? await requireRestaurant(tx, restaurantId) : null;
    const items = lines.map(({ item, dish }) => ({
      id: item.id,
      participantId: item.participantId,
      dishId: dish.id,
      name: dish.name,
      unitPrice: dish.price,
      quantity: item.quantity,
      lineTotal: dish.price * item.quantity,
      warnings: item.warnings,
    }));
    return {
      code: group.code,
      title: group.title,
      status: group.status,
      hostName: host.name,
      restaurant: restaurant && toPublicRestaurant(restaurant, host),
      participants: people.map((p) => ({
        id: p.id,
        name: p.displayName,
        diet: p.diet,
        allergens: p.allergens,
        subtotal: items
          .filter((i) => i.participantId === p.id)
          .reduce((sum, i) => sum + i.lineTotal, 0),
      })),
      items,
      total: sumLines(lines.map(toCartLine)),
      etaMinutes:
        restaurant && lines.length
          ? computeEtaMinutes(restaurant, host, maxPrep(lines.map(toCartLine)))
          : null,
    };
  }

  return {
    /** The host joins as the first participant, with their profile's diet and allergens. */
    async createGroupSession(
      ref: UserRef,
      input: { title?: string; restaurantId?: string } = {},
    ): Promise<{ group: GroupView; participantId: string }> {
      const title = requireText(input.title ?? 'Group order', 'title', 100);
      return db.transaction(async (tx) => {
        const host = await loadUser(tx, ref);
        if (input.restaurantId) {
          const { isOpen, name } = await requireRestaurant(tx, input.restaurantId);
          if (!isOpen) {
            throw new CommerceError('RESTAURANT_CLOSED', `${name} is closed.`, {
              remediation: 'Choose a restaurant that is open.',
            });
          }
        }
        const code = newCode();
        const createdAt = new Date(now());
        await tx.insert(groupSessions).values({
          code,
          hostUserId: host.id,
          restaurantId: input.restaurantId ?? null,
          status: 'open',
          title,
          createdAt,
        });
        const { key: participantId, id } = newEditKey();
        await tx.insert(groupParticipants).values({
          id,
          groupCode: code,
          displayName: host.name,
          diet: host.diet,
          allergens: host.allergens,
          createdAt,
        });
        return { group: await view(tx, code), participantId };
      });
    },

    async getGroupSession(code: string): Promise<GroupView> {
      return view(db, code);
    },

    /** Friends need only the code, not an account. `participantId` is their raw edit key. */
    async joinGroupParticipant(
      code: string,
      input: { displayName: string; diet: Diet; allergens?: string[] },
    ): Promise<{ group: GroupView; participantId: string }> {
      const displayName = requireText(input.displayName, 'displayName', 60);
      const diet = requireDiet(input.diet);
      const allergens = requireAllergens(input.allergens ?? []);
      return db.transaction(async (tx) => {
        const group = await requireOpenGroup(tx, code);
        if ((await loadParticipants(tx, group.code)).length >= MAX_PARTICIPANTS) {
          throw new CommerceError('GROUP_FULL', `A group can have ${MAX_PARTICIPANTS} people.`);
        }
        const { key: participantId, id } = newEditKey();
        await tx.insert(groupParticipants).values({
          id,
          groupCode: group.code,
          displayName,
          diet,
          allergens,
          createdAt: new Date(now()),
        });
        return { group: await view(tx, group.code), participantId };
      });
    },

    /** Adds to any quantity this participant already has of the dish. */
    async addGroupItem(
      code: string,
      input: GroupActor & { dishId: string; quantity?: number },
    ): Promise<GroupView> {
      const added = requireQuantity(input.quantity ?? 1, 1);
      return db.transaction(async (tx) => {
        const group = await requireOpenGroup(tx, code);
        const people = await loadParticipants(tx, group.code);
        const participant = requireActor(group, people, input);
        const { dish, restaurant } = await requireDish(tx, input.dishId);
        const lines = await loadLines(tx, group.code);
        const current = group.restaurantId ?? lines[0]?.dish.restaurantId;
        if (current && current !== restaurant.id) {
          throw new CommerceError(
            'CART_RESTAURANT_CONFLICT',
            'This group is ordering from a different restaurant.',
            {
              remediation: "Choose a dish from the group's restaurant.",
              details: { currentRestaurantId: current, requestedRestaurantId: restaurant.id },
            },
          );
        }
        const existing = lines.find(
          (l) => l.item.participantId === participant.id && l.dish.id === dish.id,
        );
        const quantity = requireQuantity((existing?.item.quantity ?? 0) + added, 1);
        const host = await loadUser(tx, { id: group.hostUserId });
        const decision = await judge(
          guardFor(tx, now()).engine,
          host,
          restaurant,
          participant,
          { dish, quantity },
          lines.filter((l) => l !== existing),
        );
        const warnings = decision.warnings.map((w) => w.message);
        if (existing) {
          await tx
            .update(groupCartItems)
            .set({ quantity, warnings })
            .where(eq(groupCartItems.id, existing.item.id));
        } else {
          await tx.insert(groupCartItems).values({
            id: randomUUID(),
            groupCode: group.code,
            participantId: participant.id,
            dishId: dish.id,
            quantity,
            warnings,
            createdAt: new Date(now()),
          });
        }
        return view(tx, group.code);
      });
    },

    /** Participants remove their own items. */
    async removeGroupItem(
      code: string,
      input: GroupActor & { itemId: string },
    ): Promise<GroupView> {
      return db.transaction(async (tx) => {
        const group = await requireOpenGroup(tx, code);
        const participant = requireActor(group, await loadParticipants(tx, group.code), input);
        const removed = await tx
          .delete(groupCartItems)
          .where(
            and(
              eq(groupCartItems.id, input.itemId),
              eq(groupCartItems.groupCode, group.code),
              eq(groupCartItems.participantId, participant.id),
            ),
          )
          .returning({ id: groupCartItems.id });
        if (removed.length === 0) {
          throw new CommerceError('ITEM_NOT_IN_CART', 'This item is not one of yours.');
        }
        return view(tx, group.code);
      });
    },

    /**
     * Move the group's items into the host's empty cart and lock the group. The host then previews
     * and places as usual; clearing the cart reopens the group.
     */
    async convertGroupToHostCart(ref: UserRef, code: string): Promise<CartView> {
      return db.transaction(async (tx) => {
        const host = await lockUser(tx, ref);
        const { hostUserId } = await requireGroup(tx, code);
        if (hostUserId !== host.id) {
          throw new CommerceError('GROUP_HOST_ONLY', 'Only the host can order for the group.');
        }
        const group = await requireOpenGroup(tx, code);
        const lines = await loadLines(tx, group.code);
        if (lines.length === 0) throw new CommerceError('EMPTY_CART', 'The group has no items yet.');
        if ((await loadCart(tx, host.id)).lines.length > 0) {
          throw new CommerceError('CART_NOT_EMPTY', 'Your own cart already has items.', {
            remediation: 'Order or clear your cart first. It will not be emptied for you.',
          });
        }

        const restaurant = await requireRestaurant(tx, lines[0]!.dish.restaurantId);
        const people = new Map((await loadParticipants(tx, group.code)).map((p) => [p.id, p]));
        const { engine, store } = guardFor(tx, now());
        const quantities = new Map<string, number>();
        for (const line of lines) {
          const others = lines.filter((l) => l !== line);
          const participant = people.get(line.item.participantId)!;
          await judge(engine, host, restaurant, participant, toCartLine(line), others);
          quantities.set(
            line.dish.id,
            (quantities.get(line.dish.id) ?? 0) + line.item.quantity,
          );
        }

        const head = {
          restaurantId: restaurant.id,
          maxTotal: null,
          excludeAllergens: [],
          groupCode: group.code,
          updatedAt: new Date(now()),
        };
        await tx
          .insert(carts)
          .values({ userId: host.id, ...head })
          .onConflictDoUpdate({ target: carts.userId, set: head });
        await tx
          .insert(cartItems)
          .values([...quantities].map(([dishId, quantity]) => ({ userId: host.id, dishId, quantity })));
        await tx
          .update(groupSessions)
          .set({ status: 'closed' })
          .where(eq(groupSessions.code, group.code));
        await store.invalidateForUser(host.id);
        return viewCart(tx, host);
      });
    },
  };
}

export type GroupService = ReturnType<typeof createGroupService>;

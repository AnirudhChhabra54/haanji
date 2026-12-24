import {
  CommerceError,
  getDishCompatibility,
  hashToken,
  isEditKeyFor,
  type CommerceService,
  type FoodPolicy,
  type GroupActor,
  type GroupView,
  type PublicDish,
  type User,
} from '@haanji/commerce';
import { z } from 'zod';
import { HttpError, readQuery } from './http';
import { cookieHeader, getSessionUser, readCookie } from './session';

/**
 * An edit key lets someone change their own dishes. It goes only to that person, once, as
 * `participantId` and in an HttpOnly cookie. The database has its SHA-256 as the participant's id,
 * and everybody else sees the start of that hash.
 */
const publicId = (storedId: string): string => storedId.slice(0, 16);

const normalizeCode = (code: string): string => code.trim().toUpperCase();
const cookieName = (code: string): string => `haanji_group_${normalizeCode(code)}`;
const COOKIE_SECONDS = 7 * 24 * 60 * 60;

export const participantCookie = (request: Request, code: string, editKey: string): string =>
  cookieHeader(request, cookieName(code), editKey, COOKIE_SECONDS);

export interface GroupViewer {
  user: User | null;
  isHost: boolean;
  hostId: string;
  /** The stored id, which is a hash. Null before joining. */
  participantId: string | null;
  /** What lets the viewer change their dishes. Null before joining. */
  actor: GroupActor | null;
}

export async function getGroupViewer(
  commerce: CommerceService,
  request: Request,
  view: GroupView,
): Promise<GroupViewer> {
  const row = await commerce.db.query.groupSessions.findFirst({
    columns: { hostUserId: true },
    where: (group, { eq }) => eq(group.code, view.code),
  });
  if (!row) throw new CommerceError('GROUP_NOT_FOUND', 'This group order does not exist.');
  const user = await getSessionUser(request);
  const isHost = user?.id === row.hostUserId;
  const own = readCookie(request, cookieName(view.code));
  const byKey = own ? view.participants.find((p) => isEditKeyFor(own, p)) : undefined;
  // The host joins first, and is known by their session on any device.
  const participant = byKey ?? (isHost ? view.participants[0] : undefined);
  const actor: GroupActor | null =
    own && byKey ? { participantId: own } : isHost ? { hostUserId: row.hostUserId } : null;
  return { user, isHost, hostId: row.hostUserId, participantId: participant?.id ?? null, actor };
}

/**
 * Who a change is for. Clients without cookies send the key from `join` as `participantId`; a wrong
 * one is refused (403) and never falls back to the cookie.
 */
export function resolveEditor(
  viewer: GroupViewer,
  editKey: string | undefined,
): { actor: GroupActor; participantId: string | null } {
  if (editKey) return { actor: { participantId: editKey }, participantId: hashToken(editKey) };
  if (!viewer.actor) throw new HttpError(401, 'NOT_IN_GROUP', 'Join this group order first.');
  return { actor: viewer.actor, participantId: viewer.participantId };
}

export function publicGroup(view: GroupView, viewer: Pick<GroupViewer, 'isHost' | 'participantId'>) {
  return {
    ...view,
    participants: view.participants.map((p) => ({ ...p, id: publicId(p.id) })),
    items: view.items.map((i) => ({ ...i, participantId: publicId(i.participantId) })),
    isHost: viewer.isHost,
    /** The viewer's entry in `participants`, or null before they join. */
    you: viewer.participantId && publicId(viewer.participantId),
  };
}
export type PublicGroup = ReturnType<typeof publicGroup>;

/** Judge a dish for a friend instead of for the account the menu was read with. */
export const judgeFor = (dish: PublicDish, policy: FoodPolicy): PublicDish => ({
  ...dish,
  ...getDishCompatibility({ ...dish, id: dish.dishId }, policy),
});

/**
 * Whose eyes to read the catalogue with. Friends in a group may have no account, so `?group=CODE`
 * uses the host's city and address for the list and ETAs, and the friend's own diet and allergens.
 */
export async function getCatalogViewer(
  commerce: CommerceService,
  request: Request,
): Promise<{ ref: { id: string }; policy?: FoodPolicy } | null> {
  const { group: code } = readQuery(request, z.object({ group: z.string().max(100).optional() }));
  if (!code) {
    const user = await getSessionUser(request);
    return user && { ref: user };
  }
  const view = await commerce.groups.getGroupSession(code);
  const viewer = await getGroupViewer(commerce, request, view);
  const participant = view.participants.find((p) => p.id === viewer.participantId);
  return participant ? { ref: { id: viewer.hostId }, policy: participant } : null;
}

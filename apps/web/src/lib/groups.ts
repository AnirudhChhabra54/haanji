import { createHash } from 'node:crypto';
import {
  CommerceError,
  getDishCompatibility,
  type CommerceService,
  type FoodPolicy,
  type GroupView,
  type PublicDish,
  type User,
} from '@haanji/commerce';
import { cookieHeader, getSessionUser, readCookie } from './session';

/**
 * A participant id is what lets someone change that person's dishes, so it goes only to that
 * person, in an HttpOnly cookie. Everybody else sees a hash of it.
 */
const publicId = (participantId: string): string =>
  createHash('sha256').update(participantId).digest('hex').slice(0, 16);

const normalizeCode = (code: string): string => code.trim().toUpperCase();
const cookieName = (code: string): string => `haanji_group_${normalizeCode(code)}`;
const COOKIE_SECONDS = 7 * 24 * 60 * 60;

export const participantCookie = (request: Request, code: string, participantId: string): string =>
  cookieHeader(request, cookieName(code), participantId, COOKIE_SECONDS);

export interface GroupViewer {
  user: User | null;
  isHost: boolean;
  hostId: string;
  participantId: string | null;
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
  const participant =
    view.participants.find((p) => p.id === own) ??
    // The host joins first, and is known by their session on any device.
    (isHost ? view.participants[0] : undefined);
  return { user, isHost, hostId: row.hostUserId, participantId: participant?.id ?? null };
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
  const code = new URL(request.url).searchParams.get('group');
  if (!code) {
    const user = await getSessionUser(request);
    return user && { ref: user };
  }
  const view = await commerce.groups.getGroupSession(code);
  const viewer = await getGroupViewer(commerce, request, view);
  const participant = view.participants.find((p) => p.id === viewer.participantId);
  return participant ? { ref: { id: viewer.hostId }, policy: participant } : null;
}

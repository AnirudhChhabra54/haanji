import { hashToken } from '@haanji/commerce';
import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { getGroupViewer, participantCookie, publicGroup } from '@/lib/groups';
import { HttpError, readBody, route } from '@/lib/http';
import { allergens, diet } from '@/lib/schemas';

const body = z.strictObject({ displayName: z.string().max(60), diet, allergens });

/** No account needed. `participantId` is this person's key to their own dishes, shown only here. */
export const POST = route<{ code: string }>(async (request, { code }) => {
  const input = await readBody(request, body);
  const commerce = await getCommerce();
  const before = await commerce.groups.getGroupSession(code);
  const viewer = await getGroupViewer(commerce, request, before);
  if (viewer.participantId) {
    throw new HttpError(409, 'ALREADY_JOINED', 'You have already joined this group.');
  }
  const { group, participantId } = await commerce.groups.joinGroupParticipant(code, input);
  return Response.json(
    {
      participantId,
      group: publicGroup(group, { isHost: false, participantId: hashToken(participantId) }),
    },
    {
      status: 201,
      headers: { 'Set-Cookie': participantCookie(request, group.code, participantId) },
    },
  );
});

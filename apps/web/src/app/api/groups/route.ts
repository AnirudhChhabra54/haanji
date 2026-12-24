import { hashToken } from '@haanji/commerce';
import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { participantCookie, publicGroup } from '@/lib/groups';
import { readBody, userRoute } from '@/lib/http';
import { id } from '@/lib/schemas';

const body = z.strictObject({ title: z.string().max(100).optional(), restaurantId: id.optional() });

export const POST = userRoute(async (user, request) => {
  const input = await readBody(request, body);
  const { group, participantId } = await (await getCommerce()).groups.createGroupSession(user, input);
  return Response.json(
    {
      code: group.code,
      participantId,
      group: publicGroup(group, { isHost: true, participantId: hashToken(participantId) }),
    },
    {
      status: 201,
      headers: { 'Set-Cookie': participantCookie(request, group.code, participantId) },
    },
  );
});

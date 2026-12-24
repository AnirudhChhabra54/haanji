import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { getGroupViewer, publicGroup, resolveEditor } from '@/lib/groups';
import { readBody, route } from '@/lib/http';
import { id } from '@/lib/schemas';

/** For clients without cookies. In the body, because URLs end up in access logs. */
const body = z.strictObject({ participantId: id.optional() });

/** People remove their own dishes. */
export const DELETE = route<{ code: string; itemId: string }>(async (request, { code, itemId }) => {
  const input = await readBody(request, body);
  const commerce = await getCommerce();
  const viewer = await getGroupViewer(commerce, request, await commerce.groups.getGroupSession(code));
  const { actor, participantId } = resolveEditor(viewer, input.participantId);
  const group = await commerce.groups.removeGroupItem(code, { itemId, ...actor });
  return Response.json({ group: publicGroup(group, { isHost: viewer.isHost, participantId }) });
});

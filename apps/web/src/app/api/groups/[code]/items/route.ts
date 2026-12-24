import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { getGroupViewer, publicGroup, resolveEditor } from '@/lib/groups';
import { readBody, route } from '@/lib/http';
import { id, quantity } from '@/lib/schemas';

const body = z.strictObject({
  dishId: id,
  quantity: quantity.default(1),
  /** For clients without cookies: the id returned by `join`. */
  participantId: id.optional(),
});

/** @haanji/guard judges the dish by this person's diet and allergens, not the host's. */
export const POST = route<{ code: string }>(async (request, { code }) => {
  const { participantId: editKey, ...input } = await readBody(request, body);
  const commerce = await getCommerce();
  const viewer = await getGroupViewer(commerce, request, await commerce.groups.getGroupSession(code));
  const { actor, participantId } = resolveEditor(viewer, editKey);
  const group = await commerce.groups.addGroupItem(code, { ...input, ...actor });
  return Response.json({ group: publicGroup(group, { isHost: viewer.isHost, participantId }) });
});

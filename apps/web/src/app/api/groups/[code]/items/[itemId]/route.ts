import { getCommerce } from '@/lib/commerce';
import { getGroupViewer, publicGroup } from '@/lib/groups';
import { route } from '@/lib/http';

/** People remove their own dishes. Clients without cookies pass `?participantId=`. */
export const DELETE = route<{ code: string; itemId: string }>(async (request, { code, itemId }) => {
  const commerce = await getCommerce();
  const viewer = await getGroupViewer(commerce, request, await commerce.groups.getGroupSession(code));
  const participantId =
    new URL(request.url).searchParams.get('participantId') ?? viewer.participantId ?? '';
  const group = await commerce.groups.removeGroupItem(code, { itemId, participantId });
  return Response.json({ group: publicGroup(group, { isHost: viewer.isHost, participantId }) });
});

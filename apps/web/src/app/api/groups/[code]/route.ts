import { getCommerce } from '@/lib/commerce';
import { getGroupViewer, publicGroup } from '@/lib/groups';
import { route } from '@/lib/http';

/** Anyone with the code can look. */
export const GET = route<{ code: string }>(async (request, { code }) => {
  const commerce = await getCommerce();
  const group = await commerce.groups.getGroupSession(code);
  return Response.json({ group: publicGroup(group, await getGroupViewer(commerce, request, group)) });
});

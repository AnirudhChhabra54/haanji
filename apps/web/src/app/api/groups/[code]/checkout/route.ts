import { CommerceError } from '@haanji/commerce';
import { getCommerce } from '@/lib/commerce';
import { toErrorBody, userRoute } from '@/lib/http';

/**
 * Host only. Moves the group's dishes into the host's cart and previews it. A refused preview, such
 * as one over the host's budget, is returned next to the cart, because the move itself has happened.
 */
export const POST = userRoute<{ code: string }>(async (user, _request, { code }) => {
  const commerce = await getCommerce();
  const cart = await commerce.groups.convertGroupToHostCart(user, code);
  try {
    return Response.json({ cart, preview: await commerce.previewOrder(user) });
  } catch (error) {
    if (!(error instanceof CommerceError)) throw error;
    return Response.json({ cart, preview: null, previewError: toErrorBody(error) });
  }
});

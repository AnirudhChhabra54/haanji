import { getCommerce } from '@/lib/commerce';
import { getCatalogViewer, judgeFor } from '@/lib/groups';
import { HttpError, readQuery, route } from '@/lib/http';
import { menuQuery } from '@/lib/schemas';

/** A menu with every dish judged for the viewer. `?group=CODE` judges for that group member. */
export const GET = route<{ id: string }>(async (request, { id }) => {
  const commerce = await getCommerce();
  const viewer = await getCatalogViewer(commerce, request);
  if (!viewer) throw new HttpError(401, 'NOT_SIGNED_IN', 'Sign in or join the group to see the menu.');
  const { compatibleOnly, ...filters } = readQuery(request, menuQuery);
  const { policy, ref } = viewer;
  const menu = await commerce.getMenu(ref, id, policy ? filters : { ...filters, compatibleOnly });
  const dishes = policy
    ? menu.dishes
        .map((dish) => judgeFor(dish, policy))
        .filter((dish) => dish.compatible || !compatibleOnly)
        .sort((a, b) => Number(b.compatible) - Number(a.compatible))
    : menu.dishes;
  return Response.json({ restaurant: menu.restaurant, dishes });
});

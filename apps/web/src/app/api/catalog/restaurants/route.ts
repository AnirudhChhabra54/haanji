import { getCommerce } from '@/lib/commerce';
import { getCatalogViewer } from '@/lib/groups';
import { HttpError, readQuery, route } from '@/lib/http';
import { restaurantQuery } from '@/lib/schemas';

/** Descriptions are already sanitized by @haanji/commerce. `?group=CODE` reads as a group member. */
export const GET = route(async (request) => {
  const commerce = await getCommerce();
  const viewer = await getCatalogViewer(commerce, request);
  if (!viewer) throw new HttpError(401, 'NOT_SIGNED_IN', 'Sign in or join the group to see restaurants.');
  const results = await commerce.searchRestaurants(viewer.ref, readQuery(request, restaurantQuery));
  return Response.json({
    restaurants: viewer.policy
      ? // These were worked out for the host's diet, not the friend's.
        results.map(({ topDishes: _t, compatibleDishCount: _c, blockedDishCount: _b, ...rest }) => rest)
      : results,
  });
});

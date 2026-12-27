import { resolveAgentConfig, resolveFallbackConfig } from '@haanji/agent';
import { countCatalog } from '@haanji/commerce';
import { getCommerce } from '@/lib/commerce';
import { logUnexpected, route } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Ready to serve: the database answers and holds the dataset. The first call on an empty database
 * creates and seeds it. Failures are logged on the server and never described here.
 */
export const GET = route(async () => {
  const { configured, provider } = resolveAgentConfig();
  const fallbackProvider = resolveFallbackConfig()?.provider;
  const ai = {
    aiConfigured: configured,
    aiProvider: provider ?? null,
    ...(fallbackProvider ? { fallbackProvider } : {}),
  };
  try {
    const { db, dbMode } = await getCommerce();
    const { restaurants, dishes } = await countCatalog(db);
    return Response.json({
      status: 'ok',
      dbMode,
      restaurantCount: restaurants,
      dishCount: dishes,
      ...ai,
    });
  } catch (error) {
    logUnexpected('health check', error);
    return Response.json({ status: 'error', ...ai }, { status: 503 });
  }
});

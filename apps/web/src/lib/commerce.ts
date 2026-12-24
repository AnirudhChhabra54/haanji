import { createCommerceService, type CommerceService } from '@haanji/commerce';

declare global {
  // eslint-disable-next-line no-var
  var __haanjiCommerce: Promise<CommerceService> | undefined;
}

/**
 * The one commerce service of this process. It lives on `globalThis` because Next.js loads route
 * modules separately and again on hot reload, and on-disk PGlite can be opened only once.
 */
export function getCommerce(): Promise<CommerceService> {
  return (globalThis.__haanjiCommerce ??= createCommerceService().catch((error: unknown) => {
    // Let the next request try again.
    globalThis.__haanjiCommerce = undefined;
    throw error;
  }));
}

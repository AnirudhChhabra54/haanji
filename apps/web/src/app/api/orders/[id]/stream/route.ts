import { getCommerce } from '@/lib/commerce';
import { logUnexpected, userRoute } from '@/lib/http';
import { sleep, sseResponse } from '@/lib/sse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const INTERVAL_MS = 2000;

/**
 * Live status as `status` events, then one `end` event when the order is delivered or cancelled.
 * Every event is the whole order, and the status comes from its timestamps, so a client that
 * reconnects has missed nothing.
 */
export const GET = userRoute<{ id: string }>(async (user, request, { id }) => {
  const commerce = await getCommerce();
  // Before the stream opens, so that another user's order is a plain 404.
  const first = await commerce.trackOrder(user, id);

  return sseResponse(request, async ({ send }, signal) => {
    let order = first;
    while (!signal.aborted) {
      send('status', order);
      if (order.final) return send('end', { status: order.status });
      await sleep(INTERVAL_MS, signal);
      if (signal.aborted) return;
      try {
        order = await commerce.trackOrder(user, id);
      } catch (error) {
        // Closing makes EventSource reconnect after the `retry` delay.
        return logUnexpected('order stream', error);
      }
    }
  });
});

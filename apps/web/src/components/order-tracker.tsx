'use client';

import type { OrderStatus, OrderView } from '@haanji/commerce';
import { useEffect, useRef, useState } from 'react';
import { api, toBody } from '@/lib/api-client';
import type { ApiErrorBody } from '@/lib/http';
import { STATUS_LABELS, formatTime, rupees } from '@/lib/options';
import { Badge, Button, Code, Problem } from './ui';

const STEPS: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

/** The order, kept live by /api/orders/[id]/stream. EventSource reconnects on its own. */
function useOrderStream(orderId: string, initial: OrderView | null, onFinal?: () => void) {
  const [order, setOrder] = useState(initial);
  const [live, setLive] = useState(false);
  const finished = useRef(onFinal);
  useEffect(() => {
    finished.current = onFinal;
  });
  useEffect(() => {
    const source = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/stream`);
    source.addEventListener('status', (event) => {
      setLive(true);
      setOrder(JSON.parse(event.data) as OrderView);
    });
    source.addEventListener('end', () => {
      source.close();
      setLive(false);
      finished.current?.();
    });
    source.onerror = () => setLive(false);
    return () => source.close();
  }, [orderId]);
  return { order, live, setOrder };
}

export function OrderTracker({
  orderId,
  initial = null,
  onFinal,
  onClose,
}: {
  orderId: string;
  initial?: OrderView | null;
  onFinal?: () => void;
  onClose?: () => void;
}) {
  const { order, live, setOrder } = useOrderStream(orderId, initial, onFinal);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  if (!order) return <p className="p-5 text-walnut">Loading order {orderId}</p>;

  const cancelled = order.status === 'CANCELLED';
  const step = STEPS.indexOf(order.status);
  const arrival = new Date(order.placedAt).getTime() + order.etaMinutes * 60_000;

  const cancel = async () => {
    setCancelling(true);
    setError(null);
    try {
      setOrder((await api<{ order: OrderView }>(`/api/orders/${orderId}/cancel`, { body: {} })).order);
    } catch (cause) {
      setError(toBody(cause));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <section aria-label={`Order ${orderId}`} className="relative overflow-hidden rounded-2xl border border-line bg-white p-5">
      {!cancelled && (
        <span
          aria-hidden
          lang="hi"
          className="absolute top-3 right-4 animate-stamp rounded-md border-[3px] border-tandoor px-2 pt-0.5 font-stamp text-xl leading-tight text-tandoor"
        >
          हाँ जी
        </span>
      )}
      <h2 className="pr-24 font-display text-xl font-bold">{order.restaurant.name}</h2>
      <p className="mt-0.5 text-sm text-walnut">
        <Code>{order.orderId}</Code>, {rupees(order.total)}
      </p>

      {cancelled ? (
        <p className="mt-4 font-semibold text-chili">This order was cancelled.</p>
      ) : (
        <>
          <p aria-live="polite" className="mt-4 text-lg font-semibold">
            {STATUS_LABELS[order.status]}
            <span className="ml-2 text-sm font-normal text-walnut">
              {order.final ? 'Enjoy your food.' : `Estimated arrival ${formatTime(arrival)}`}
            </span>
          </p>
          <div className="relative mt-4" aria-hidden>
            <div className="absolute top-[7px] right-[10%] left-[10%] h-0.5 bg-line">
              <div
                className="h-full bg-cardamom transition-[width] duration-700"
                style={{ width: `${(step / (STEPS.length - 1)) * 100}%` }}
              />
            </div>
            <ol className="relative grid grid-cols-5 text-center text-xs">
              {STEPS.map((status, i) => (
                <li key={status} className={i <= step ? 'font-semibold' : 'text-walnut'}>
                  <span
                    className={`mx-auto mb-1.5 block size-4 rounded-full border-2 transition-colors duration-700 ${i <= step ? 'border-cardamom bg-cardamom' : 'border-line-strong bg-white'} ${i === step && !order.final ? 'ring-4 ring-cardamom/20' : ''}`}
                  />
                  {STATUS_LABELS[status]}
                </li>
              ))}
            </ol>
          </div>
        </>
      )}

      {error && <div className="mt-3"><Problem error={error} /></div>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {!order.final && (
          <Badge tone={live ? 'green' : 'amber'}>{live ? 'Live' : 'Reconnecting'}</Badge>
        )}
        {!order.final && (
          <span className="text-xs text-walnut">The demo kitchen finishes in about 2½ minutes.</span>
        )}
        <span className="ml-auto flex gap-2">
          {order.cancellable && (
            <Button variant="danger" size="sm" busy={cancelling} onClick={cancel}>
              Cancel order
            </Button>
          )}
          {order.final && onClose && (
            <Button variant="secondary" size="sm" onClick={onClose}>
              Close
            </Button>
          )}
        </span>
      </div>
    </section>
  );
}

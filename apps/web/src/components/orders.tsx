'use client';

import type { OrderView } from '@haanji/commerce';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, toBody } from '@/lib/api-client';
import type { ApiErrorBody } from '@/lib/http';
import { STATUS_LABELS, formatDate, rupees } from '@/lib/options';
import { useApp } from './app-provider';
import { OrderTracker } from './order-tracker';
import { Badge, Button, Code, Loading, Problem, buttonClass } from './ui';
import { UsualCard, useUsual } from './usual-card';

export function Orders() {
  const { addDishes, busy, ordersVersion, ordersChanged } = useApp();
  const usual = useUsual();
  const [orders, setOrders] = useState<OrderView[] | null>(null);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  /** Orders that were live when this page opened stay on their tracking card once they finish. */
  const [tracked, setTracked] = useState<string[]>([]);

  useEffect(() => {
    api<{ orders: OrderView[] }>('/api/orders').then(
      (r) => {
        setOrders(r.orders);
        const live = r.orders.filter((o) => !o.final).map((o) => o.orderId);
        setTracked((ids) => [...new Set([...live, ...ids])]);
      },
      (cause) => setError(toBody(cause)),
    );
  }, [ordersVersion]);

  if (error) return <Problem error={error} />;
  if (!orders) return <Loading label="Loading your orders" />;
  if (orders.length === 0) {
    return (
      <div className="space-y-4">
        <p className="text-walnut">You have not ordered yet. Your orders and favourites will be kept here.</p>
        <Link href="/browse" className={buttonClass()}>Browse restaurants</Link>
      </div>
    );
  }
  const past = orders.filter((o) => !tracked.includes(o.orderId));

  return (
    <div className="space-y-10">
      {tracked.length > 0 && (
        <section className="space-y-4">
          <h2 className="font-display text-2xl font-bold">Live now</h2>
          <div className="grid gap-4 lg:grid-cols-2">
            {tracked.map((id) => (
              <OrderTracker key={id} orderId={id} initial={orders.find((o) => o.orderId === id)} onFinal={ordersChanged} />
            ))}
          </div>
        </section>
      )}
      {usual.length > 0 && (
        <section className="space-y-4">
          <h2 className="font-display text-2xl font-bold">Order again</h2>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {usual.map((u) => <UsualCard key={u.restaurant.id} usual={u} />)}
          </div>
        </section>
      )}
      {past.length > 0 && (
        <section>
          <h2 className="font-display text-2xl font-bold">Past orders</h2>
          <ul className="mt-4 divide-y divide-line rounded-xl border border-line bg-white">
            {past.map((o) => (
              <li key={o.orderId} className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-semibold">
                    {o.restaurant.name}
                    <Badge tone={o.status === 'CANCELLED' ? 'red' : 'green'}>{STATUS_LABELS[o.status]}</Badge>
                    {o.groupCode && <Badge>Group</Badge>}
                  </p>
                  <p className="mt-1">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
                  <p className="mt-1 text-sm text-walnut">
                    {formatDate(o.placedAt)}, <Code>{o.orderId}</Code>
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-semibold tabular-nums">{rupees(o.total)}</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => addDishes(o.items.map(({ dishId, quantity }) => ({ dishId, quantity })))}
                  >
                    Add to cart
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

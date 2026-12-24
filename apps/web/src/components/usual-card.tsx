'use client';

import type { UsualOrder } from '@haanji/commerce';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { plural, rupees } from '@/lib/options';
import { useApp } from './app-provider';
import { Badge, Button, DietMark } from './ui';

/** Past favourites, checked against today's menu and the current profile. */
export function useUsual(): UsualOrder[] {
  const { user, ordersVersion } = useApp();
  const [usual, setUsual] = useState<UsualOrder[]>([]);
  useEffect(() => {
    const stop = new AbortController();
    api<{ usual: UsualOrder[] }>('/api/usual', { signal: stop.signal }).then(
      (r) => setUsual(r.usual),
      () => {},
    );
    return () => stop.abort();
  }, [user, ordersVersion]);
  return usual;
}

export function UsualCard({ usual }: { usual: UsualOrder }) {
  const { addDishes, busy } = useApp();
  const { restaurant, dishes, orderCount, currentTotal, reorderable } = usual;
  const available = dishes.filter((d) => d.available);

  return (
    <section aria-label={`Your usual from ${restaurant.name}`} className="rounded-xl border border-line bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold">Your usual from {restaurant.name}</h2>
          <p className="text-sm text-walnut">
            Ordered {orderCount === 1 ? 'once' : orderCount === 2 ? 'twice' : `${orderCount} times`}.
            Checked against today’s menu and your profile.
          </p>
        </div>
        <Button
          size="sm"
          disabled={busy || available.length === 0}
          onClick={() => addDishes(available.map((d) => ({ dishId: d.dish.dishId, quantity: d.lastQuantity })))}
        >
          {reorderable
            ? `Add all, ${rupees(currentTotal)}`
            : available.length
              ? `Add ${plural(available.length, 'dish', 'dishes')}, ${rupees(currentTotal)}`
              : 'Not available now'}
        </Button>
      </div>
      <ul className="mt-3 space-y-2">
        {dishes.map((d) => (
          <li key={d.dish.dishId} className="text-sm">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <DietMark vegType={d.dish.vegType} />
              <span className="font-medium">
                {d.lastQuantity} × {d.dish.name}
              </span>
              <span className="text-walnut">{rupees(d.dish.price)}</span>
              {d.available ? <Badge tone="green">Still fits you</Badge> : <Badge tone="red">Unavailable</Badge>}
              {d.available && <Badge tone={d.priceChanged ? 'amber' : 'plain'}>{d.priceChanged ? 'Price changed' : 'Same price'}</Badge>}
              {d.dish.warnings.length > 0 && <Badge tone="amber">Not listed / unverified</Badge>}
            </div>
            {d.notes.length > 0 && <p className="mt-0.5 pl-6 text-walnut">{d.notes.join(' ')}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

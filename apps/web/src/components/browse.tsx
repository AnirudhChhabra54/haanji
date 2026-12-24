'use client';

import type { RestaurantResult } from '@haanji/commerce';
import { X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, toBody } from '@/lib/api-client';
import type { ApiErrorBody } from '@/lib/http';
import { CITIES, CUISINES, plural, rupees } from '@/lib/options';
import { Dialog, useApp } from './app-provider';
import { MenuPanel, OpenBadge, ShieldBadge } from './menu';
import { Badge, Button, Code, DietMark, Field, Loading, Problem, Select, buttonClass } from './ui';

const NO_FILTERS = {
  city: '',
  query: '',
  cuisine: '',
  food: '',
  minSpice: '',
  maxSpice: '',
  maxPrice: '',
  maxEtaMinutes: '',
  openOnly: false,
};

export function Browse() {
  const { user, cart, addDishes } = useApp();
  const [filters, setFilters] = useState(NO_FILTERS);
  const [results, setResults] = useState<RestaurantResult[] | null>(null);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    // Waits for a pause in typing.
    const timer = setTimeout(() => {
      const { food, openOnly, ...rest } = filters;
      const params = new URLSearchParams(Object.entries(rest).filter(([, value]) => value !== ''));
      if (food) params.set(food, 'true');
      if (openOnly) params.set('openOnly', 'true');
      api<{ restaurants: RestaurantResult[] }>(`/api/catalog/restaurants?${params}`, { signal: stop.signal }).then(
        (r) => {
          setResults(r.restaurants);
          setError(null);
        },
        (cause) => !stop.signal.aborted && setError(toBody(cause)),
      );
    }, 200);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [filters, user]);

  const bind = (key: Exclude<keyof typeof NO_FILTERS, 'openOnly'>) => ({
    value: filters[key],
    onChange: (e: { target: { value: string } }) => setFilters({ ...filters, [key]: e.target.value }),
  });
  const spice = [0, 1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>);

  return (
    <>
      <form
        role="search"
        onSubmit={(e) => e.preventDefault()}
        className="grid grid-cols-2 gap-3 rounded-xl border border-line bg-white p-4 sm:grid-cols-4"
      >
        <Field className="col-span-2" label="Search" type="search" placeholder="Masala dosa, biryani, a restaurant" {...bind('query')} />
        <Select label="City" value={filters.city || user?.city} onChange={bind('city').onChange}>
          {CITIES.map((c) => <option key={c}>{c}</option>)}
        </Select>
        <Select label="Cuisine" {...bind('cuisine')}>
          <option value="">Any</option>
          {CUISINES.map((c) => <option key={c}>{c}</option>)}
        </Select>
        <Select className="col-span-2 sm:col-span-1" label="Food" {...bind('food')}>
          <option value="">Any</option>
          <option value="vegOnly">Veg only</option>
          <option value="jainOnly">Jain only</option>
        </Select>
        <div className="col-span-2 grid grid-cols-2 gap-2 sm:col-span-1">
          <Select label="Spice from" {...bind('minSpice')}><option value="">Any</option>{spice}</Select>
          <Select label="Spice to" {...bind('maxSpice')}><option value="">Any</option>{spice}</Select>
        </div>
        <Field label="Dish up to (₹)" type="number" min={0} placeholder="Any" {...bind('maxPrice')} />
        <Field label="Arrives within (min)" type="number" min={1} placeholder="Any" {...bind('maxEtaMinutes')} />
        <div className="col-span-2 flex flex-wrap items-center justify-between gap-3 sm:col-span-4">
          <label className="flex items-center gap-2 text-[15px] font-medium">
            <input
              type="checkbox"
              checked={filters.openOnly}
              onChange={(e) => setFilters({ ...filters, openOnly: e.target.checked })}
              className="size-4 accent-tandoor"
            />
            Open restaurants only
          </label>
          <Button variant="quiet" size="sm" onClick={() => setFilters(NO_FILTERS)}>
            Reset filters
          </Button>
        </div>
      </form>

      <div className="mt-6">
        {error ? (
          <Problem error={error} />
        ) : !results ? (
          <Loading label="Finding restaurants" />
        ) : (
          <>
            <p role="status" className="mb-3 text-sm text-walnut">
              {results.length ? plural(results.length, 'restaurant') : 'Nothing matches. Remove a filter or two.'}
            </p>
            <ul className="grid gap-4 md:grid-cols-2">
              {results.map((r) => (
                <li key={r.id} className={`flex flex-col rounded-xl border border-line p-4 ${r.isOpen ? 'bg-white' : 'bg-husk'}`}>
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="font-display text-xl leading-tight font-bold">{r.name}</h2>
                    <OpenBadge isOpen={r.isOpen} />
                  </div>
                  <p className="mt-0.5 text-sm text-walnut">
                    {r.cuisine}, rated {r.rating}, from {r.etaMinutes} min, {'₹'.repeat(r.priceBand)} <Code>{r.id}</Code>
                  </p>
                  <p className="mt-2 text-[15px]">{r.description}</p>
                  {r.descriptionSanitized && <p className="mt-2"><ShieldBadge /></p>}
                  <ul className="mt-3 space-y-1 text-sm">
                    {r.topDishes.map((d) => (
                      <li key={d.dishId} className="flex items-center gap-2">
                        <DietMark vegType={d.vegType} />
                        <span className="min-w-0 flex-1 truncate">{d.name}</span>
                        <span className="tabular-nums">{rupees(d.price)}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
                    <Badge tone="green">{r.compatibleDishCount} allowed</Badge>
                    {r.blockedDishCount > 0 && <Badge tone="red">{r.blockedDishCount} blocked for you</Badge>}
                    <Button size="sm" variant="secondary" className="ml-auto" aria-label={`See menu of ${r.name}`} onClick={() => setOpenId(r.id)}>
                      See menu
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {cart && cart.items.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white px-4 py-3">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
            <p className="min-w-0 truncate">
              <span className="font-semibold">{rupees(cart.total)}</span>{' '}
              <span className="text-walnut">from {cart.restaurant?.name}</span>
            </p>
            <Link href="/#slip" className={buttonClass()}>Go to order slip</Link>
          </div>
        </div>
      )}
      {openId && (
        <Dialog side label="Menu" onClose={() => setOpenId(null)}>
          <div className="relative p-5 sm:p-6">
            <Button variant="quiet" size="sm" aria-label="Close menu" className="absolute top-4 right-4" onClick={() => setOpenId(null)}>
              <X aria-hidden className="size-5" />
            </Button>
            <MenuPanel restaurantId={openId} onAdd={(d) => addDishes([{ dishId: d.dishId, quantity: 1 }])} />
          </div>
        </Dialog>
      )}
    </>
  );
}

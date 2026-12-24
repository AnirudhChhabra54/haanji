'use client';

import type { Suggestions, Weather } from '@haanji/commerce';
import { CloudRain, Plus, Snowflake, Sun, ThermometerSun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { WEATHER_OPTIONS, formatTime, rupees } from '@/lib/options';
import { useApp } from './app-provider';
import { Button, DietMark } from './ui';

const ICONS = { clear: Sun, rainy: CloudRain, hot: ThermometerSun, cool: Snowflake };

export function SmartBar({ weather, onWeather }: { weather: Weather; onWeather(w: Weather): void }) {
  const { user, addDishes, busy } = useApp();
  const [data, setData] = useState<Suggestions | null>(null);
  const [failed, setFailed] = useState(false);

  // The user object changes when the profile does, and the picks depend on it.
  useEffect(() => {
    const stop = new AbortController();
    api<Suggestions>(`/api/suggestions?limit=6&weather=${weather}`, { signal: stop.signal }).then(
      (next) => {
        setData(next);
        setFailed(false);
      },
      () => !stop.signal.aborted && setFailed(true),
    );
    return () => stop.abort();
  }, [weather, user]);

  return (
    <section aria-label="Ideas for now">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-lg font-bold">
          {data?.headline ?? 'Ideas for now'}
          <span className="ml-2 font-sans text-sm font-normal text-walnut">
            {formatTime(Date.now())} in {user?.city}
          </span>
        </h2>
        <div role="group" aria-label="Weather outside" className="flex rounded-lg bg-husk p-1">
          {WEATHER_OPTIONS.map(({ value, label }) => {
            const Icon = ICONS[value];
            return (
              <button
                key={value}
                type="button"
                aria-pressed={weather === value}
                onClick={() => onWeather(value)}
                className="flex h-8 items-center gap-1.5 rounded-md px-1.5 text-sm sm:px-2.5 font-medium text-walnut aria-pressed:bg-white aria-pressed:text-ink"
              >
                <Icon aria-hidden className="size-4" />
                {label}
              </button>
            );
          })}
        </div>
      </div>
      {failed && <p className="mt-3 text-sm text-walnut">Ideas could not be loaded.</p>}
      {data && data.suggestions.length === 0 && (
        <p className="mt-3 text-sm text-walnut">Nothing open nearby fits your profile right now.</p>
      )}
      <ul className="mt-3 flex snap-x gap-3 overflow-x-auto pb-2">
        {data?.suggestions.map(({ dish, restaurant, reason }) => (
          <li key={dish.dishId} className="flex w-56 shrink-0 snap-start flex-col rounded-lg border border-line bg-white p-3">
            <div className="flex items-start gap-2">
              <span className="mt-0.5"><DietMark vegType={dish.vegType} /></span>
              <p className="leading-snug font-semibold">{dish.name}</p>
            </div>
            <p className="mt-1 text-sm text-walnut">{restaurant.name}</p>
            <p className="mt-1 mb-3 text-xs text-walnut">{reason}</p>
            <div className="mt-auto flex items-center justify-between">
              <span className="font-semibold">{rupees(dish.price)}</span>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                aria-label={`Add ${dish.name}`}
                onClick={() => addDishes([{ dishId: dish.dishId, quantity: 1 }])}
              >
                <Plus aria-hidden className="size-4" />
                Add
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

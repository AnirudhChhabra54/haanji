'use client';

import type { Menu, PublicDish, PublicRestaurant } from '@haanji/commerce';
import { Flame, Plus, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, toBody } from '@/lib/api-client';
import type { ApiErrorBody } from '@/lib/http';
import { allergenLabel, rupees } from '@/lib/options';
import { Badge, Button, Code, DietMark, Loading, Problem, inputClass } from './ui';

export const ShieldBadge = () => (
  <Badge tone="green" title="This description contained instructions aimed at AI assistants. Haanji removed them.">
    <ShieldCheck aria-hidden className="size-3.5" />
    Prompt injection removed
  </Badge>
);

export const OpenBadge = ({ isOpen }: Pick<PublicRestaurant, 'isOpen'>) =>
  isOpen ? <Badge tone="green">Open</Badge> : <Badge tone="red">Closed</Badge>;

function Verdict({ dish }: { dish: PublicDish }) {
  if (!dish.compatible) {
    const reasons = [
      ...dish.matchedAllergens.map(allergenLabel),
      ...(dish.dietCompatible
        ? []
        : [dish.vegType === 'veg' ? 'not Jain-friendly' : dish.vegType === 'egg' ? 'has egg' : 'non-veg']),
    ];
    return <Badge tone="red">Blocked: {reasons.join(', ')}</Badge>;
  }
  if (dish.warnings.length) {
    // The message starts with the allergen in quotes.
    const names = dish.warnings.map((w) => /^"([^"]+)"/.exec(w.message)?.[1]).filter(Boolean);
    return (
      <Badge tone="amber" title={dish.warnings.map((w) => w.message).join(' ')}>
        Warning: {names.join(', ')} not listed / unverified
      </Badge>
    );
  }
  return <Badge tone="green">Allowed</Badge>;
}

function DishRow({ dish, isOpen, busy, onAdd }: { dish: PublicDish; isOpen: boolean; busy: boolean; onAdd(): void }) {
  return (
    <li className="flex gap-3 border-b border-line py-3.5 last:border-0">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 leading-snug font-semibold">
          <DietMark vegType={dish.vegType} jain={dish.jainFriendly} />
          {dish.name} <Code>{dish.dishId}</Code>
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-walnut">
          <span className="font-semibold text-ink">{rupees(dish.price)}</span>
          <span className="inline-flex items-center gap-0.5" title={`Spice ${dish.spiceLevel} out of 5`}>
            <Flame aria-hidden className="size-3.5 text-tandoor" />
            {dish.spiceLevel}/5
          </span>
          <span>{dish.etaMinutes} min</span>
          <span>Rated {dish.rating}</span>
        </p>
        <p className="mt-1 text-sm text-walnut">
          {dish.allergens.length
            ? `Contains ${dish.allergens.map(allergenLabel).join(', ')}`
            : 'No allergens listed'}
        </p>
        <p className="mt-1.5"><Verdict dish={dish} /></p>
      </div>
      <Button
        size="sm"
        variant="secondary"
        disabled={!isOpen || !dish.compatible || busy}
        aria-label={`Add ${dish.name} ${dish.dishId}`}
        onClick={onAdd}
      >
        <Plus aria-hidden className="size-4" />
        Add
      </Button>
    </li>
  );
}

/** A restaurant's menu, judged for the signed-in user or, with `group`, for that group member. */
export function MenuPanel({
  restaurantId,
  group,
  onAdd,
}: {
  restaurantId: string;
  group?: string;
  onAdd(dish: PublicDish): Promise<unknown>;
}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  const [query, setQuery] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const stop = new AbortController();
    const suffix = group ? `?group=${encodeURIComponent(group)}` : '';
    api<Menu>(`/api/catalog/restaurants/${restaurantId}${suffix}`, { signal: stop.signal }).then(
      setMenu,
      (cause) => !stop.signal.aborted && setError(toBody(cause)),
    );
    return () => stop.abort();
  }, [restaurantId, group]);

  if (error) return <Problem error={error} />;
  if (!menu) return <Loading label="Loading the menu" />;
  const { restaurant } = menu;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const dishes = menu.dishes.filter(
    (d) =>
      (d.compatible || !onlyMine) &&
      words.every((w) => `${d.name} ${d.dishId}`.toLowerCase().includes(w)),
  );

  return (
    <div>
      <h2 className="pr-12 font-display text-2xl font-bold">{restaurant.name}</h2>
      <p className="mt-1 text-sm text-walnut">
        {restaurant.cuisine} in {restaurant.city}, rated {restaurant.rating}, from {restaurant.etaMinutes} min{' '}
        <Code>{restaurant.id}</Code>
      </p>
      <p className="mt-2 flex flex-wrap gap-1.5">
        <OpenBadge isOpen={restaurant.isOpen} />
        {restaurant.descriptionSanitized && <ShieldBadge />}
      </p>
      <p className="mt-3">{restaurant.description}</p>
      {!restaurant.isOpen && (
        <p className="mt-3 rounded-lg bg-chili-wash px-3 py-2 text-sm font-medium text-chili">
          This restaurant is closed and is not taking orders.
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input
          type="search"
          aria-label="Find a dish"
          placeholder="Find a dish"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className={`${inputClass} min-w-40 flex-1`}
        />
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={onlyMine}
            onChange={(e) => setOnlyMine(e.target.checked)}
            className="size-4 accent-tandoor"
          />
          Hide blocked dishes
        </label>
      </div>
      <ul className="mt-2">
        {dishes.map((dish) => (
          <DishRow
            key={dish.dishId}
            dish={dish}
            isOpen={restaurant.isOpen}
            busy={busy}
            onAdd={async () => {
              setBusy(true);
              await onAdd(dish);
              setBusy(false);
            }}
          />
        ))}
      </ul>
      {dishes.length === 0 && <p className="py-8 text-walnut">No dishes match. Try another word or show blocked dishes.</p>}
    </div>
  );
}

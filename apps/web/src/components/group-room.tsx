'use client';

import type { CartView, Diet, OrderPreview, PublicDish, PublicRestaurant } from '@haanji/commerce';
import { Copy, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, toBody } from '@/lib/api-client';
import type { PublicGroup } from '@/lib/groups';
import type { ApiErrorBody } from '@/lib/http';
import { allergenLabel, dietLabel, plural, rupees } from '@/lib/options';
import { useApp } from './app-provider';
import { MenuPanel } from './menu';
import { AllergenPicker, DietPicker } from './profile-fields';
import { Badge, Button, Code, Field, Loading, Notice, Page, Problem } from './ui';

const POLL_MS = 3000;

function JoinForm({ code, onJoined }: { code: string; onJoined(group: PublicGroup): void }) {
  const { user } = useApp();
  const [diet, setDiet] = useState<Diet>(user?.diet ?? 'veg');
  const [allergens, setAllergens] = useState<string[]>(user?.allergens ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  const join = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const displayName = String(new FormData(event.currentTarget).get('displayName'));
    setBusy(true);
    try {
      const { group } = await api<{ group: PublicGroup }>(`/api/groups/${code}/join`, {
        body: { displayName, diet, allergens },
      });
      onJoined(group);
    } catch (cause) {
      setError(toBody(cause));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={join} className="max-w-lg space-y-5 rounded-xl border border-line bg-white p-5">
      <div>
        <h2 className="font-display text-2xl font-bold">Join in</h2>
        <p className="mt-1 text-walnut">
          Your dishes are checked against your own diet and allergies. Everyone in the group can see them.
        </p>
      </div>
      <Field label="Your name" name="displayName" defaultValue={user?.name} maxLength={60} required />
      <DietPicker value={diet} onChange={setDiet} />
      <AllergenPicker value={allergens} onChange={setAllergens} />
      {error && <Problem error={error} />}
      <Button type="submit" busy={busy}>Join group order</Button>
    </form>
  );
}

function RestaurantPicker({ code, onPick }: { code: string; onPick(id: string): void }) {
  const [restaurants, setRestaurants] = useState<(PublicRestaurant & { etaMinutes: number })[] | null>(null);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  useEffect(() => {
    api<{ restaurants: (PublicRestaurant & { etaMinutes: number })[] }>(
      `/api/catalog/restaurants?openOnly=true&group=${code}`,
    ).then(
      (r) => setRestaurants(r.restaurants),
      (cause) => setError(toBody(cause)),
    );
  }, [code]);
  if (error) return <Problem error={error} />;
  if (!restaurants) return <Loading label="Finding restaurants" />;
  return (
    <div>
      <h2 className="font-display text-2xl font-bold">Pick a restaurant</h2>
      <p className="mt-1 text-walnut">The first dish anyone adds settles it for the whole group.</p>
      <ul className="mt-4 divide-y divide-line">
        {restaurants.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => onPick(r.id)} className="flex w-full items-baseline justify-between gap-3 py-3 text-left hover:text-tandoor-deep">
              <span className="font-semibold">{r.name}</span>
              <span className="text-sm text-walnut">{r.cuisine}, {r.etaMinutes} min</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GroupRoom({ code }: { code: string }) {
  const router = useRouter();
  const { user, cart, clearCart, loadCheckout } = useApp();
  const [group, setGroup] = useState<PublicGroup | null>(null);
  const [loadError, setLoadError] = useState<ApiErrorBody | null>(null);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api<{ group: PublicGroup }>(`/api/groups/${code}`).then(
        (r) => {
          setGroup(r.group);
          setLoadError(null);
        },
        (cause) => setLoadError(toBody(cause)),
      ),
    [code],
  );
  useEffect(() => {
    void load();
    const timer = setInterval(() => !document.hidden && void load(), POLL_MS);
    return () => clearInterval(timer);
    // Signing in can reveal the host, so load again then.
  }, [load, user]);

  if (!group) {
    return <Page title="Group order">{loadError ? <Problem error={loadError} /> : <Loading />}</Page>;
  }

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(toBody(cause));
    } finally {
      setBusy(false);
    }
  };
  const change = (path: string, options: { method?: string; body?: unknown }) =>
    run(async () => setGroup((await api<{ group: PublicGroup }>(`/api/groups/${code}${path}`, options)).group));
  const checkout = () =>
    run(async () => {
      const r = await api<{ cart: CartView; preview: OrderPreview | null; previewError?: ApiErrorBody }>(
        `/api/groups/${code}/checkout`,
        { body: {} },
      );
      loadCheckout(r.cart, r.preview, r.previewError);
      router.push('/#slip');
    });

  const isOpen = group.status === 'open';
  const restaurantId = group.restaurant?.id ?? picked;
  const link = `${window.location.origin}/group/${group.code}`;

  return (
    <Page
      title={group.title}
      intro={`Hosted by ${group.hostName}. ${group.restaurant ? `Ordering from ${group.restaurant.name}.` : 'No restaurant chosen yet.'}`}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          onClick={() => navigator.clipboard.writeText(link).then(() => setCopied(true), () => {})}
        >
          <Copy aria-hidden className="size-4" />
          {copied ? 'Link copied' : 'Copy invite link'}
        </Button>
        <span className="font-mono text-sm break-all text-walnut select-all">{link}</span>
      </div>
      {!isOpen && (
        <div className="mt-5 max-w-2xl">
          <Notice
            tone="green"
            title={group.status === 'ordered' ? 'This order has been placed.' : `${group.hostName} is checking out.`}
          >
            {group.status === 'closed' && 'Dishes are locked. They unlock if the host clears the cart.'}
          </Notice>
        </div>
      )}

      <div className="mt-8 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="order-2 min-w-0 lg:order-1">
          {!isOpen ? null : !group.you ? (
            // Remounts when the account loads, to start from its profile.
            <JoinForm key={user?.email ?? ''} code={group.code} onJoined={setGroup} />
          ) : restaurantId ? (
            <div className="rounded-xl border border-line bg-white p-5">
              {!group.restaurant && (
                <Button variant="quiet" size="sm" className="mb-3" onClick={() => setPicked(null)}>
                  Choose another restaurant
                </Button>
              )}
              <MenuPanel
                key={restaurantId}
                restaurantId={restaurantId}
                group={group.code}
                onAdd={(d: PublicDish) => change('/items', { body: { dishId: d.dishId, quantity: 1 } })}
              />
            </div>
          ) : (
            <div className="rounded-xl border border-line bg-white p-5">
              <RestaurantPicker code={group.code} onPick={setPicked} />
            </div>
          )}
        </div>

        <aside aria-label="Everyone’s dishes" className="order-1 drop-shadow-sm lg:sticky lg:top-24 lg:order-2">
          <div className="slip rounded-t-xl px-5 pt-5">
            <h2 className="font-display text-xl font-bold">
              {plural(group.participants.length, 'person', 'people')}
              {group.etaMinutes !== null && <span className="ml-2 font-sans text-sm font-normal text-walnut">about {group.etaMinutes} min</span>}
            </h2>
            <ul className="mt-3 divide-y divide-dashed divide-line-strong border-y border-dashed border-line-strong">
              {group.participants.map((p) => {
                const items = group.items.filter((i) => i.participantId === p.id);
                const isYou = p.id === group.you;
                return (
                  <li key={p.id} className="py-3">
                    <div className="flex justify-between gap-2">
                      <p className="font-semibold">{p.name}{isYou && <span className="font-normal text-walnut"> (you)</span>}</p>
                      <span className="tabular-nums">{rupees(p.subtotal)}</span>
                    </div>
                    <p className="mt-1 flex flex-wrap gap-1">
                      <Badge tone="green">{dietLabel(p.diet)}</Badge>
                      {p.allergens.map((a) => <Badge key={a} tone="red">No {allergenLabel(a)}</Badge>)}
                    </p>
                    {items.length === 0 && <p className="mt-1.5 text-sm text-walnut">Nothing yet</p>}
                    <ul className="mt-1.5 space-y-1.5">
                      {items.map((i) => (
                        <li key={i.id} className="text-sm">
                          <div className="flex items-center gap-2">
                            <span className="min-w-0 flex-1">{i.quantity} × {i.name} <Code>{i.dishId}</Code></span>
                            <span className="tabular-nums">{rupees(i.lineTotal)}</span>
                            {isYou && isOpen && (
                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`Remove ${i.name}`}
                                onClick={() => change(`/items/${i.id}`, { method: 'DELETE' })}
                                className="grid size-8 place-items-center rounded text-walnut hover:bg-chili-wash hover:text-chili"
                              >
                                <Trash2 aria-hidden className="size-4" />
                              </button>
                            )}
                          </div>
                          {i.warnings.map((w) => <p key={w} className="text-xs text-saffron-ink">{w}</p>)}
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
            <p className="flex items-baseline justify-between py-3 font-semibold">
              Total <span className="font-display text-2xl font-bold tabular-nums">{rupees(group.total)}</span>
            </p>
            {error && (
              <div className="pb-3">
                <Problem
                  error={error}
                  action={
                    error.code === 'CART_NOT_EMPTY' && cart?.restaurant ? (
                      <Button size="sm" variant="danger" onClick={async () => { await clearCart(); setError(null); }}>
                        Clear my cart ({cart.restaurant.name})
                      </Button>
                    ) : null
                  }
                />
              </div>
            )}
            {isOpen && (
              <div className="pb-3">
                {group.isHost ? (
                  <Button className="w-full" busy={busy} disabled={group.items.length === 0} onClick={checkout}>
                    Load into my cart and preview
                  </Button>
                ) : (
                  <p className="text-sm text-walnut">{group.hostName} places the order when everyone is ready.</p>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </Page>
  );
}

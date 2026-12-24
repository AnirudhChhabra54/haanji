'use client';

import type { RestaurantResult } from '@haanji/commerce';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api, toBody } from '@/lib/api-client';
import type { ApiErrorBody } from '@/lib/http';
import { RequireUser } from './auth-card';
import { Button, Field, Problem, Select } from './ui';

function CreateGroup() {
  const router = useRouter();
  const [restaurants, setRestaurants] = useState<RestaurantResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiErrorBody | null>(null);
  useEffect(() => {
    api<{ restaurants: RestaurantResult[] }>('/api/catalog/restaurants?openOnly=true').then(
      (r) => setRestaurants(r.restaurants),
      () => {},
    );
  }, []);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = String(form.get('title')).trim();
    const restaurantId = String(form.get('restaurantId'));
    setBusy(true);
    try {
      const { code } = await api<{ code: string }>('/api/groups', {
        body: { ...(title ? { title } : {}), ...(restaurantId ? { restaurantId } : {}) },
      });
      router.push(`/group/${code}`);
    } catch (cause) {
      setError(toBody(cause));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={create} className="space-y-4 rounded-xl border border-line bg-white p-5">
      <Field label="What is it for?" name="title" maxLength={100} placeholder="Friday team lunch" />
      <Select label="Restaurant" name="restaurantId">
        <option value="">Let the first dish decide</option>
        {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.cuisine})</option>)}
      </Select>
      {error && <Problem error={error} />}
      <Button type="submit" busy={busy}>Start group order</Button>
    </form>
  );
}

export function GroupStart() {
  const router = useRouter();
  return (
    <div className="grid items-start gap-10 lg:grid-cols-2">
      <section className="space-y-4">
        <h2 className="font-display text-2xl font-bold">Start one</h2>
        <RequireUser reason="You need an account to host, because the order goes to your address. Friends can join without one.">
          <CreateGroup />
        </RequireUser>
      </section>
      <section className="space-y-4">
        <h2 className="font-display text-2xl font-bold">Join one</h2>
        <form
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const code = String(new FormData(e.currentTarget).get('code')).trim().toUpperCase();
            router.push(`/group/${encodeURIComponent(code)}`);
          }}
        >
          <Field className="flex-1" label="Group code" name="code" required maxLength={8} placeholder="8 letters and numbers" />
          <Button type="submit" variant="secondary">Open group</Button>
        </form>
      </section>
    </div>
  );
}

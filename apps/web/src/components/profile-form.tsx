'use client';

import type { Diet } from '@haanji/commerce';
import { useState, type FormEvent } from 'react';
import { api, toBody } from '@/lib/api-client';
import type { ApiErrorBody } from '@/lib/http';
import { CITIES } from '@/lib/options';
import type { PublicUser } from '@/lib/session';
import { useApp } from './app-provider';
import { RequireUser } from './auth-card';
import { AllergenPicker, DietPicker } from './profile-fields';
import { Button, Field, Problem, Select } from './ui';

function ProfileForm({ user }: { user: PublicUser }) {
  const { updateUser, toast } = useApp();
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState(user.allergens);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiErrorBody | null>(null);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError(null);
    try {
      const { user: saved } = await api<{ user: PublicUser }>('/api/auth/profile', {
        method: 'PATCH',
        body: {
          name: form.name,
          // Sending the same city again would move the saved location, so send only a change.
          ...(form.city === user.city ? {} : { city: form.city }),
          ...(form.address?.trim() ? { address: form.address } : {}),
          diet,
          allergens,
          defaultBudget: form.budget ? Number(form.budget) : null,
        },
      });
      updateUser(saved);
      setAllergens(saved.allergens);
      toast({ tone: 'green', text: 'Profile saved. Every dish is now checked against it.' });
    } catch (cause) {
      setError(toBody(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="grid gap-8 rounded-xl border border-line bg-white p-5 sm:p-6 lg:grid-cols-2">
      <div className="space-y-4">
        <Field label="Name" name="name" defaultValue={user.name} maxLength={100} required />
        <Select label="City" name="city" defaultValue={user.city}>
          {CITIES.map((c) => <option key={c}>{c}</option>)}
        </Select>
        <Field
          label="Delivery address"
          name="address"
          defaultValue={user.address}
          maxLength={300}
          required={user.address !== ''}
          hint="Orders only ever go here. No assistant can change it."
        />
        <Field
          label="Usual budget per order (₹, optional)"
          name="budget"
          type="number"
          min={0}
          defaultValue={user.defaultBudget ?? ''}
          hint="Going over it needs your OK before the order can be placed."
        />
      </div>
      <div className="space-y-6">
        <DietPicker value={diet} onChange={setDiet} />
        <AllergenPicker value={allergens} onChange={setAllergens} />
      </div>
      <div className="space-y-3 lg:col-span-2">
        {error && <Problem error={error} />}
        <Button type="submit" busy={busy}>Save profile</Button>
      </div>
    </form>
  );
}

export function Profile() {
  const { user } = useApp();
  return (
    <RequireUser reason="Sign in to edit your profile.">
      {user && <ProfileForm key={user.email} user={user} />}
    </RequireUser>
  );
}

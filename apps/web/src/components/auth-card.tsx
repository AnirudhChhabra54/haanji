'use client';

import type { Diet } from '@haanji/commerce';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, toBody } from '@/lib/api-client';
import type { ApiErrorBody } from '@/lib/http';
import { CITIES } from '@/lib/options';
import type { PublicUser } from '@/lib/session';
import { useApp } from './app-provider';
import { AllergenPicker, DietPicker } from './profile-fields';
import { Button, Field, Loading, Problem, Select } from './ui';

export function AuthCard() {
  const { signIn } = useApp();
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [busy, setBusy] = useState<'demo' | 'form' | null>(null);
  const [error, setError] = useState<ApiErrorBody | null>(null);

  const send = async (kind: 'demo' | 'form', path: string, body: unknown) => {
    setBusy(kind);
    setError(null);
    try {
      signIn((await api<{ user: PublicUser }>(path, { body })).user);
    } catch (cause) {
      setError(toBody(cause));
      setBusy(null);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const { email, password, name, city, address } = form;
    void send(
      'form',
      `/api/auth/${mode}`,
      mode === 'login'
        ? { email, password }
        : {
            email,
            password,
            city,
            diet,
            allergens,
            ...(name?.trim() ? { name } : {}),
            ...(address?.trim() ? { address } : {}),
          },
    );
  };

  return (
    <section aria-label="Get started" className="rounded-2xl border border-line bg-white p-5 sm:p-6">
      <Button
        size="lg"
        className="w-full"
        busy={busy === 'demo'}
        disabled={busy !== null}
        onClick={() => send('demo', '/api/auth/demo', {})}
      >
        Try the live demo
      </Button>
      <p className="mt-2 text-center text-sm text-walnut">
        Opens a veg, peanut-free profile in Bengaluru with a few past orders. No sign-up.
      </p>

      <div role="group" aria-label="Account" className="mt-5 grid grid-cols-2 rounded-lg bg-husk p-1">
        {(['signup', 'login'] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => {
              setMode(m);
              setError(null);
            }}
            className="h-9 rounded-md text-sm font-semibold text-walnut aria-pressed:bg-white aria-pressed:text-ink"
          >
            {m === 'signup' ? 'Create account' : 'Sign in'}
          </button>
        ))}
      </div>

      <form onSubmit={submit} className="mt-4 space-y-4">
        <Field label="Email" name="email" type="email" autoComplete="email" required />
        <Field
          label="Password"
          name="password"
          type="password"
          minLength={8}
          autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
          hint={mode === 'signup' ? 'At least 8 characters' : undefined}
          required
        />
        {mode === 'signup' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Name" name="name" autoComplete="name" />
              <Select label="City" name="city">
                {CITIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </div>
            <Field
              label="Delivery address"
              name="address"
              autoComplete="street-address"
              hint="Needed before you can order. You can add it later."
            />
            <DietPicker value={diet} onChange={setDiet} />
            <AllergenPicker value={allergens} onChange={setAllergens} />
          </>
        )}
        {error && <Problem error={error} />}
        <Button
          type="submit"
          variant="secondary"
          className="w-full"
          busy={busy === 'form'}
          disabled={busy !== null}
        >
          {mode === 'signup' ? 'Create account' : 'Sign in'}
        </Button>
      </form>
    </section>
  );
}

/** Shows the sign-in card in place of a page that needs an account. */
export function RequireUser({ reason, children }: { reason: string; children: ReactNode }) {
  const { user } = useApp();
  if (user === undefined) return <Loading />;
  if (user) return children;
  return (
    <div className="max-w-md space-y-4">
      <p className="font-medium">{reason}</p>
      <AuthCard />
    </div>
  );
}

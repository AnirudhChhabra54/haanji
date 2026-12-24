'use client';

import type { PublicDish } from '@haanji/commerce';
import { Clock, Minus, Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { plural, rupees } from '@/lib/options';
import { useApp, type Confirmation } from './app-provider';
import { OrderTracker } from './order-tracker';
import { Badge, Button, Code, DietMark, Notice, Problem, buttonClass } from './ui';

export function CartPanel() {
  const { activeOrderId, setActiveOrderId, ordersChanged } = useApp();
  return (
    <div className="space-y-4">
      {activeOrderId && (
        <OrderTracker
          key={activeOrderId}
          orderId={activeOrderId}
          onFinal={ordersChanged}
          onClose={() => setActiveOrderId(null)}
        />
      )}
      <OrderSlip />
    </div>
  );
}

function OrderSlip() {
  const { user, cart, problem, busy, confirmation, setQuantity, clearCart, previewOrder } = useApp();
  const [cap, setCap] = useState('');
  const [accepted, setAccepted] = useState(false);

  const total = cart?.total;
  useEffect(() => setAccepted(false), [total]);

  if (!cart?.restaurant || cart.items.length === 0) {
    return (
      <div className="drop-shadow-sm">
        <section aria-label="Order slip" className="slip rounded-t-xl px-5 pt-5">
          <h2 className="font-display text-xl font-bold">Your order slip is empty</h2>
          <p className="mt-1 mb-4 text-walnut">
            Ask for something in the chat, or pick dishes from a menu. They appear here as you go.
          </p>
          {problem && <div className="mb-4"><Problem error={problem} /></div>}
          <Link href="/browse" className={buttonClass('secondary')}>
            Browse restaurants
          </Link>
          <div className="h-3" />
        </section>
      </div>
    );
  }

  const { restaurant, items, warnings, blockers } = cart;
  const overBudget = problem?.code === 'OVER_PROFILE_BUDGET';
  // A new limit can clear EXCEEDS_MAX_TOTAL, so let the user try one. Nothing here clears the others.
  const stuck = blockers.some((b) => b.code !== 'EXCEEDS_MAX_TOTAL' || cap === '');
  const alternatives = (problem?.details?.alternatives ?? []) as PublicDish[];
  const count = items.reduce((n, i) => n + i.quantity, 0);

  return (
    <div className="drop-shadow-sm">
      <section aria-label="Order slip" className="slip rounded-t-xl">
        <header className="flex items-start gap-3 px-5 pt-5">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-xl leading-tight font-bold">{restaurant.name}</h2>
            <p className="mt-0.5 text-sm text-walnut">{restaurant.cuisine}, {plural(count, 'item')}</p>
          </div>
          {cart.etaMinutes !== null && (
            <Badge tone="orange">
              <Clock aria-hidden className="size-3.5" />
              {cart.etaMinutes} min
            </Badge>
          )}
        </header>
        {(cart.groupCode || cart.maxTotal !== null) && (
          <p className="flex flex-wrap gap-1.5 px-5 pt-2">
            {cart.maxTotal !== null && (
              <Badge tone="amber" title="max_total: the server refuses any order above this">
                Hard limit {rupees(cart.maxTotal)}
              </Badge>
            )}
            {cart.groupCode && <Badge>Group {cart.groupCode}</Badge>}
          </p>
        )}

        <ul className="mt-3 divide-y divide-dashed divide-line-strong border-y border-dashed border-line-strong px-5">
          {items.map((item) => (
            <li key={item.dishId} className="py-3">
              <div className="flex items-start gap-2">
                <span className="mt-0.5"><DietMark vegType={item.vegType} jain={item.jainFriendly} /></span>
                <p className="min-w-0 flex-1 leading-snug font-medium">
                  {item.name} <Code>{item.dishId}</Code>
                </p>
                <p className="font-semibold tabular-nums">{rupees(item.lineTotal)}</p>
              </div>
              <div className="mt-2 flex items-center justify-between">
                <span className="text-sm text-walnut">{rupees(item.unitPrice)} each</span>
                <div className="flex items-center rounded-lg border border-line-strong">
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={item.quantity === 1 ? `Remove ${item.name}` : `One less ${item.name}`}
                    onClick={() => setQuantity(item.dishId, item.quantity - 1)}
                    className="grid size-9 place-items-center rounded-l-lg hover:bg-husk"
                  >
                    <Minus aria-hidden className="size-4" />
                  </button>
                  <span className="w-7 text-center font-semibold tabular-nums">{item.quantity}</span>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`One more ${item.name}`}
                    onClick={() => setQuantity(item.dishId, item.quantity + 1)}
                    className="grid size-9 place-items-center rounded-r-lg hover:bg-husk"
                  >
                    <Plus aria-hidden className="size-4" />
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>

        <div className="space-y-3 px-5 pt-3 pb-3">
          <dl className="space-y-1">
            <div className="flex justify-between text-sm text-walnut">
              <dt>Subtotal, no extra fees</dt>
              <dd className="tabular-nums">{rupees(cart.subtotal)}</dd>
            </div>
            <div className="flex items-baseline justify-between">
              <dt className="font-semibold">Total</dt>
              <dd className="font-display text-2xl font-bold tabular-nums">{rupees(cart.total)}</dd>
            </div>
          </dl>

          {blockers.filter((b) => b.code !== problem?.code).map((b, i) => (
            <Notice key={`${b.code}${i}`} tone="red" code={b.code}>{b.message}</Notice>
          ))}
          {warnings.map((w, i) => (
            <Notice key={`${w.code}${i}`} tone="amber" code={w.code}>{w.message}</Notice>
          ))}

          {confirmation ? (
            <ConfirmCard key={confirmation.confirmationId} confirmation={confirmation} address={cart.deliveryAddress} />
          ) : (
            <>
              {problem && (
                <Problem
                  error={problem}
                  action={
                    problem.code === 'MISSING_ADDRESS' ? (
                      <Link href="/profile" className="font-semibold underline">
                        Add a delivery address
                      </Link>
                    ) : alternatives.length ? (
                      <p>Cheaper here: {alternatives.map((d) => `${d.name} (${rupees(d.price)})`).join(', ')}.</p>
                    ) : null
                  }
                />
              )}
              {overBudget && (
                <label className="flex items-start gap-2.5 rounded-lg border border-line-strong p-3 text-sm">
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(e) => setAccepted(e.target.checked)}
                    className="mt-0.5 size-4 accent-tandoor"
                  />
                  <span>
                    I am fine with {rupees(cart.total)}
                    {user?.defaultBudget != null && `, over my usual ${rupees(user.defaultBudget)}`}.
                  </span>
                </label>
              )}
              <label className="flex items-center justify-between gap-3 text-sm">
                <span className="text-walnut">Set a hard limit for this cart (optional)</span>
                <span className="flex h-9 w-28 items-center rounded-md border border-field bg-white px-2 focus-within:outline-2 focus-within:outline-tandoor">
                  ₹
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={cap}
                    placeholder={cart.maxTotal?.toString()}
                    onChange={(e) => setCap(e.target.value)}
                    className="w-full bg-transparent pl-1 outline-none placeholder:text-walnut"
                  />
                </span>
              </label>
              <div className="flex gap-2">
                <Button variant="quiet" disabled={busy} onClick={clearCart}>
                  Clear cart
                </Button>
                <Button
                  className="flex-1"
                  busy={busy}
                  disabled={stuck || (overBudget && !accepted)}
                  onClick={async () => {
                    await previewOrder({
                      ...(accepted ? { acknowledgeOverBudget: true } : {}),
                      ...(cap !== '' ? { maxTotal: Number(cap) } : {}),
                    });
                    setCap('');
                  }}
                >
                  Preview order
                </Button>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function useSecondsLeft(expiresAt: string): number {
  const left = () => Math.max(0, Math.ceil((Date.parse(expiresAt) - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(left()), 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expiresAt]);
  return seconds;
}

function ConfirmCard({ confirmation, address }: { confirmation: Confirmation; address: string }) {
  const { busy, placeOrder, previewOrder, setConfirmation } = useApp();
  const seconds = useSecondsLeft(confirmation.expiresAt);
  const second = confirmation.stage === 'second';
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

  if (seconds === 0) {
    return (
      <Notice
        tone="amber"
        title="This preview has expired"
        action={
          <Button size="sm" variant="secondary" busy={busy} onClick={() => previewOrder()}>
            Preview again
          </Button>
        }
      >
        Nothing was ordered.
      </Notice>
    );
  }
  return (
    <div role="group" aria-label="Confirm your order" className="rounded-xl border-2 border-tandoor bg-tandoor-wash p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-display text-lg font-bold">{second ? 'Confirm once more' : 'Haan ji?'}</h3>
        <span className="font-mono text-sm tabular-nums" aria-label={`Valid for ${clock}`}>{clock}</span>
      </div>
      <p className="mt-1 text-sm">
        {second
          ? `Nothing has been ordered yet. ${rupees(confirmation.total)} is a large order, so please check it again.`
          : `${rupees(confirmation.total)}, delivered to`}
      </p>
      <p className="mt-0.5 text-sm font-semibold">{address}</p>
      {confirmation.requiresHighValueReconfirm && (
        <p className="mt-2 text-sm text-walnut">Orders over ₹2,000 are confirmed twice. This is the first.</p>
      )}
      <Button size="lg" className="mt-3 w-full" busy={busy} onClick={placeOrder}>
        {second ? `Haan ji, order for ${rupees(confirmation.total)}` : 'Haan ji, place order'}
      </Button>
      <Button size="sm" variant="quiet" className="mt-1 w-full" disabled={busy} onClick={() => setConfirmation(null)}>
        Not yet
      </Button>
    </div>
  );
}

'use client';

import type { Weather } from '@haanji/commerce';
import { useState } from 'react';
import { useApp } from './app-provider';
import { CartPanel } from './cart-panel';
import { Chat } from './chat';
import { SmartBar } from './smart-bar';
import { UsualCard, useUsual } from './usual-card';

export function Workspace() {
  const { cart, confirmation } = useApp();
  const [tab, setTab] = useState<'chat' | 'slip'>(() =>
    window.location.hash === '#slip' ? 'slip' : 'chat',
  );
  const [weather, setWeather] = useState<Weather>('clear');
  const [usual] = useUsual();
  const count = cart?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;

  return (
    <main id="main" tabIndex={-1} className="mx-auto flex h-[calc(100dvh-65px)] max-w-[1440px] flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_410px]">
      <h1 className="sr-only">Order with Haanji</h1>
      <div role="group" aria-label="View" className="grid shrink-0 grid-cols-2 border-b border-line lg:hidden">
        {(['chat', 'slip'] as const).map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={tab === t}
            onClick={() => setTab(t)}
            className="h-12 border-b-2 border-transparent font-semibold text-walnut aria-pressed:border-tandoor aria-pressed:text-ink"
          >
            {t === 'chat' ? 'Chat' : `Order slip${count ? ` (${count})` : ''}`}
            {t === 'slip' && confirmation && (
              <span className="ml-1.5 inline-block size-2 rounded-full bg-tandoor" aria-label="waiting for you" />
            )}
          </button>
        ))}
      </div>
      <div className={`${tab === 'chat' ? 'flex' : 'hidden'} min-h-0 flex-1 flex-col lg:flex`}>
        <Chat weather={weather} onShowSlip={() => setTab('slip')}>
          <SmartBar weather={weather} onWeather={setWeather} />
          {usual && <UsualCard usual={usual} />}
        </Chat>
      </div>
      <aside
        aria-label="Order slip and tracking"
        className={`${tab === 'slip' ? 'block' : 'hidden'} min-h-0 flex-1 overflow-y-auto border-line bg-husk p-4 lg:block lg:border-l lg:p-5`}
      >
        <CartPanel />
      </aside>
    </main>
  );
}

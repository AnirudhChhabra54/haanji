'use client';

import { Bike, LogOut, Menu, Plug, ShieldCheck, Store, UserRound, Users, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { allergenLabel, dietLabel } from '@/lib/options';
import { useApp } from './app-provider';
import { Button } from './ui';

const LINKS = [
  { href: '/browse', label: 'Browse', icon: Store },
  { href: '/orders', label: 'Orders', icon: Bike },
  { href: '/group', label: 'Group order', icon: Users },
  { href: '/mcp-setup', label: 'Connect AI', icon: Plug },
  { href: '/profile', label: 'Profile', icon: UserRound },
];

export function Nav() {
  const { user, signOut } = useApp();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const safety = user && [
    user.city,
    dietLabel(user.diet),
    ...(user.allergens.length ? [`no ${user.allergens.map(allergenLabel).join(', ')}`] : []),
  ];

  return (
    <header
      className="sticky top-0 z-40 border-b border-line bg-canvas"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        setOpen(false);
        event.currentTarget.querySelector<HTMLElement>('[aria-controls="site-links"]')?.focus();
      }}
    >
      <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-3 px-4 sm:px-6">
        <Link href="/" className="font-display text-2xl font-black text-tandoor" aria-label="Haanji, home">
          Haanji
        </Link>
        {safety && (
          <Link
            href="/profile"
            title="Every dish is checked against this. Change it in your profile."
            className="flex min-w-0 items-center gap-1.5 rounded-full bg-cardamom-wash px-3 py-1.5 text-sm font-medium text-cardamom"
          >
            <ShieldCheck aria-hidden className="size-4 shrink-0" />
            <span className="truncate">{safety.join(', ')}</span>
          </Link>
        )}
        <Button
          variant="quiet"
          size="sm"
          className="ml-auto lg:hidden"
          aria-expanded={open}
          aria-controls="site-links"
          aria-label={open ? 'Close menu' : 'Open menu'}
          onClick={() => setOpen(!open)}
        >
          {open ? <X aria-hidden className="size-5" /> : <Menu aria-hidden className="size-5" />}
        </Button>
        <nav
          id="site-links"
          aria-label="Main"
          className={`${open ? 'flex' : 'hidden'} absolute inset-x-0 top-full flex-col gap-1 border-b border-line bg-canvas p-4 lg:static lg:ml-auto lg:flex lg:flex-row lg:border-0 lg:p-0`}
        >
          {LINKS.map(({ href, label, icon: Icon }) => {
            const current = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                onClick={() => setOpen(false)}
                aria-current={current ? 'page' : undefined}
                className={`flex items-center gap-2 rounded-md px-3 py-2 text-[15px] font-medium ${current ? 'bg-husk text-ink' : 'text-walnut hover:text-ink'}`}
              >
                <Icon aria-hidden className="size-4" />
                {label}
              </Link>
            );
          })}
          {user && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void signOut();
              }}
              className="flex items-center gap-2 rounded-md px-3 py-2 text-[15px] font-medium text-walnut hover:text-ink"
            >
              <LogOut aria-hidden className="size-4" />
              Sign out
            </button>
          )}
        </nav>
      </div>
    </header>
  );
}

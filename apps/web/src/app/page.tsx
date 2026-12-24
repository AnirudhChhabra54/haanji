'use client';

import { useApp } from '@/components/app-provider';
import { Hero } from '@/components/hero';
import { Loading } from '@/components/ui';
import { Workspace } from '@/components/workspace';

export default function Home() {
  const { user } = useApp();
  if (user === undefined) return <main id="main" tabIndex={-1} className="px-6"><Loading /></main>;
  return user ? <Workspace key={user.email} /> : <Hero />;
}

import type { Metadata } from 'next';
import { RequireUser } from '@/components/auth-card';
import { Browse } from '@/components/browse';
import { Page } from '@/components/ui';

export const metadata: Metadata = { title: 'Browse' };

export default function BrowsePage() {
  return (
    <Page title="Browse restaurants" intro="Every dish is marked for your diet and allergies before you add it.">
      <RequireUser reason="Sign in so that menus can be checked against your diet and allergies.">
        <Browse />
      </RequireUser>
    </Page>
  );
}

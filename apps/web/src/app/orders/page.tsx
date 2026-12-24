import type { Metadata } from 'next';
import { RequireUser } from '@/components/auth-card';
import { Orders } from '@/components/orders';
import { Page } from '@/components/ui';

export const metadata: Metadata = { title: 'Orders' };

export default function OrdersPage() {
  return (
    <Page title="Your orders">
      <RequireUser reason="Sign in to see your orders.">
        <Orders />
      </RequireUser>
    </Page>
  );
}

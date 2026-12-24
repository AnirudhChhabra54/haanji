import type { Metadata } from 'next';
import Link from 'next/link';
import { Page, buttonClass } from '@/components/ui';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <Page title="This page does not exist" intro="The link may be old or mistyped.">
      <Link href="/" className={buttonClass()}>Go to Haanji</Link>
    </Page>
  );
}

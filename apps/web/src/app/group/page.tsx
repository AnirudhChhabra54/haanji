import type { Metadata } from 'next';
import { GroupStart } from '@/components/group-start';
import { Page } from '@/components/ui';

export const metadata: Metadata = { title: 'Group order' };

export default function GroupPage() {
  return (
    <Page
      title="Order together"
      intro="Share a link. Everyone picks their own dishes, checked against their own diet and allergies, and one person places the order."
    >
      <GroupStart />
    </Page>
  );
}

import type { Metadata } from 'next';
import { Profile } from '@/components/profile-form';
import { Page } from '@/components/ui';

export const metadata: Metadata = { title: 'Profile' };

export default function ProfilePage() {
  return (
    <Page
      title="Your profile"
      intro="The server checks every dish and order against this, whether you order here, in chat, or through another assistant."
    >
      <Profile />
    </Page>
  );
}

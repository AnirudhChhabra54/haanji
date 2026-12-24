'use client';

import { useApp } from '@/components/app-provider';
import { RequireUser } from '@/components/auth-card';
import { ProfileForm } from '@/components/profile-form';
import { Page } from '@/components/ui';

export default function ProfilePage() {
  const { user } = useApp();
  return (
    <Page
      title="Your profile"
      intro="The server checks every dish and order against this, whether you order here, in chat, or through another assistant."
    >
      <RequireUser reason="Sign in to edit your profile.">
        {user && <ProfileForm key={user.email} user={user} />}
      </RequireUser>
    </Page>
  );
}

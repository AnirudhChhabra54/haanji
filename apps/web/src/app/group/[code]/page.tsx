import type { Metadata } from 'next';
import { GroupRoom } from '@/components/group-room';

export const metadata: Metadata = { title: 'Group order' };

export default async function GroupRoomPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <GroupRoom code={code} />;
}

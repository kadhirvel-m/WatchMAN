import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { EventDetail } from '@/features/events/event-detail';

export const generateMetadata = () => screenMetadata('eventDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('events:read');
  const { id } = await params;
  return <EventDetail id={id} />;
}

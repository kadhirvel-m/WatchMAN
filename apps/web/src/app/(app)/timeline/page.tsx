import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { EventTimeline } from '@/features/events/event-timeline';

export const generateMetadata = () => screenMetadata('eventTimeline');

export default async function Page() {
  await requirePermission('events:read');
  return <EventTimeline />;
}

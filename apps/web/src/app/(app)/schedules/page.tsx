import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { SchedulesList } from '@/features/configure-notify/schedules';

export const generateMetadata = () => screenMetadata('schedules');

export default async function Page() {
  await requirePermission('schedules:read');
  return <SchedulesList />;
}

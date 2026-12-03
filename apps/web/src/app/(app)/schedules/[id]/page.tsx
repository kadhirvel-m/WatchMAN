import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { ScheduleDetail } from '@/features/configure-notify/schedules';

export const generateMetadata = () => screenMetadata('scheduleDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('schedules:read');
  const { id } = await params;
  return <ScheduleDetail id={id} />;
}

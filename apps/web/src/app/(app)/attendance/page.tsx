import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AttendanceView } from '@/features/attendance/attendance-view';

export const generateMetadata = () => screenMetadata('attendance');

export default async function Page() {
  await requirePermission('attendance:read');
  return <AttendanceView />;
}

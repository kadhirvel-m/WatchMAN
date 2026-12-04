import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { EmergencyView } from '@/features/admin-emergency/emergency-view';

export const generateMetadata = () => screenMetadata('globalEmergency');

export default async function Page() {
  await requirePermission('admin:emergency');
  return <EmergencyView />;
}

import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AlertsView } from '@/features/alerts/alerts-view';

export const generateMetadata = () => screenMetadata('alertInbox');

export default async function Page() {
  await requirePermission('alerts:read');
  return <AlertsView />;
}

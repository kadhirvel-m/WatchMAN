import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { OfflineQueue } from '@/features/tech-offline/offline-view';

export const generateMetadata = () => screenMetadata('offlineQueue');

export default async function Page() {
  await requirePermission('tech:surveys');
  return <OfflineQueue />;
}

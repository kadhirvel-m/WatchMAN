import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { LiveSharesView } from '@/features/live/live-shares';

export const generateMetadata = () => screenMetadata('liveShares');

export default async function Page() {
  await requirePermission('cameras:live');
  return <LiveSharesView />;
}

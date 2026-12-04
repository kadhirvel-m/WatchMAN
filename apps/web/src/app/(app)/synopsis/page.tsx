import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { SynopsisView } from '@/features/operations/synopsis-view';

export const generateMetadata = () => screenMetadata('overnightSynopsis');

export default async function Page() {
  await requirePermission('clips:view');
  return <SynopsisView />;
}

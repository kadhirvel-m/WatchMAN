import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PackingView } from '@/features/operations/packing-view';

export const generateMetadata = () => screenMetadata('packingClips');

export default async function Page() {
  await requirePermission('clips:view');
  return <PackingView />;
}

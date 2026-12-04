import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PacksView } from '@/features/evidence/packs-view';

export const generateMetadata = () => screenMetadata('evidencePacks');

export default async function Page() {
  await requirePermission('evidence:read');
  return <PacksView />;
}

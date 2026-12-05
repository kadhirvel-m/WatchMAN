import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PackBuilder } from '@/features/evidence/pack-builder';

export const generateMetadata = () => screenMetadata('evidenceBuilder');

export default async function Page() {
  await requirePermission('evidence:export');
  return <PackBuilder />;
}

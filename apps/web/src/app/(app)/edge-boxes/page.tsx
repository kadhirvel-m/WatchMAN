import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { EdgeBoxes } from '@/features/configure-devices/bl';

export const generateMetadata = () => screenMetadata('edgeBoxes');

export default async function Page() {
  await requirePermission('sites:read');
  return <EdgeBoxes />;
}

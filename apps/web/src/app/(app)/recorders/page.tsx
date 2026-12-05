import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { RecordersList } from '@/features/configure-devices/recorders';

export const generateMetadata = () => screenMetadata('recorders');

export default async function Page() {
  await requirePermission('cameras:read');
  return <RecordersList />;
}

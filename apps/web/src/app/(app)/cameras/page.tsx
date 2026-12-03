import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { CamerasList } from '@/features/configure-devices/cameras';

export const generateMetadata = () => screenMetadata('cameras');

export default async function Page() {
  await requirePermission('cameras:read');
  return <CamerasList />;
}

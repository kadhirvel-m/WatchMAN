import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { CameraNewV2 } from '@/features/configure-devices/camera-new';

export const generateMetadata = () => screenMetadata('cameraNew');

export default async function Page() {
  await requirePermission('cameras:write');
  return <CameraNewV2 />;
}

import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { ImageQualityView } from '@/features/configure-devices/privacy';

export const generateMetadata = () => screenMetadata('imageQuality');

export default async function Page() {
  await requirePermission('cameras:read');
  return <ImageQualityView />;
}

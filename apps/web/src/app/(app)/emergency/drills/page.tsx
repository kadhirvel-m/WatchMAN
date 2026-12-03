import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { PanicDrills } from '@/features/configure-emergency/emergency';

export const generateMetadata = () => screenMetadata('emergencyDrills');

export default async function Page() {
  await requirePermission('emergency:read');
  return <PanicDrills />;
}

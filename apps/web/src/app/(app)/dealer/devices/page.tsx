import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerDevices } from '@/features/dealer-devices/devices-view';

export const generateMetadata = () => screenMetadata('dealerDevices');

export default async function Page() {
  await requirePermission('dealer:customers');
  return <DealerDevices />;
}

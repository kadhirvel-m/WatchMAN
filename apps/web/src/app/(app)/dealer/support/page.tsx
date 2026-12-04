import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerSupport } from '@/features/dealer-support/support-view';

export const generateMetadata = () => screenMetadata('dealerSupport');

export default async function Page() {
  // Dealers only: technicians and customers also hold support:read but have their own support screens.
  await requirePermission({ allOf: ['support:read', 'dealer:leads'] });
  return <DealerSupport />;
}

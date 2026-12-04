import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerSupport } from '@/features/dealer-support/support-view';

export const generateMetadata = () => screenMetadata('dealerSupport');

export default async function Page() {
  await requirePermission('support:read');
  return <DealerSupport />;
}

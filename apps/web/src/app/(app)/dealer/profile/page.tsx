import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerProfile } from '@/features/dealer-profile/profile-view';

export const generateMetadata = () => screenMetadata('dealerProfile');

export default async function Page() {
  await requirePermission('dealer:leads');
  return <DealerProfile />;
}

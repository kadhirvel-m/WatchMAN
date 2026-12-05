import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerNew } from '@/features/admin-dealers/dealer-form';

export const generateMetadata = () => screenMetadata('dealerNew');

export default async function Page() {
  await requirePermission('admin:dealers');
  return <DealerNew />;
}

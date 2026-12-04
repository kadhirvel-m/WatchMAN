import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { QuietHours } from '@/features/configure-notify/settings';

export const generateMetadata = () => screenMetadata('quietHours');

export default async function Page() {
  await requirePermission('notifications:read');
  return <QuietHours />;
}

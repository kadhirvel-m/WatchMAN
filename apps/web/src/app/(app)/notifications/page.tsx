import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { NotificationSettingsV2 } from '@/features/configure-notify/settings';

export const generateMetadata = () => screenMetadata('notificationSettings');

export default async function Page() {
  await requirePermission('notifications:read');
  return <NotificationSettingsV2 />;
}

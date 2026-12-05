import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { Recipients } from '@/features/configure-notify/settings';

export const generateMetadata = () => screenMetadata('whatsappRecipients');

export default async function Page() {
  await requirePermission('notifications:read');
  return <Recipients />;
}

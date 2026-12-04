import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { TenantEmergency } from '@/features/configure-emergency/emergency';

export const generateMetadata = () => screenMetadata('tenantEmergency');

export default async function Page() {
  await requirePermission('emergency:read');
  return <TenantEmergency />;
}

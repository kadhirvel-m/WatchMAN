import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { Webhooks } from '@/features/configure-integrations/access';

export const generateMetadata = () => screenMetadata('webhooks');

export default async function Page() {
  await requirePermission('integrations:read');
  return <Webhooks />;
}

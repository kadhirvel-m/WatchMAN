import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { ApiKeys } from '@/features/configure-integrations/access';

export const generateMetadata = () => screenMetadata('apiKeys');

export default async function Page() {
  await requirePermission('integrations:read');
  return <ApiKeys />;
}

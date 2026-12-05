import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { ApiKeyNew } from '@/features/configure-integrations/access';

export const generateMetadata = () => screenMetadata('apiKeyNew');

export default async function Page() {
  await requirePermission('api_keys:manage');
  return <ApiKeyNew />;
}

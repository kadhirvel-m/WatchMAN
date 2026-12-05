import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { IntegrationNew } from '@/features/configure-integrations/connectors';

export const generateMetadata = () => screenMetadata('integrationNew');

export default async function Page() {
  await requirePermission('integrations:write');
  return <IntegrationNew />;
}

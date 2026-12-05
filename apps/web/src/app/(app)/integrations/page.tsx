import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { IntegrationsHub } from '@/features/configure-integrations/connectors';

export const generateMetadata = () => screenMetadata('integrations');

export default async function Page() {
  await requirePermission('integrations:read');
  return <IntegrationsHub />;
}

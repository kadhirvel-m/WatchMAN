import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { IntegrationRuns } from '@/features/configure-integrations/connectors';

export const generateMetadata = () => screenMetadata('integrationRuns');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('integrations:read');
  const { id } = await params;
  return <IntegrationRuns id={id} />;
}

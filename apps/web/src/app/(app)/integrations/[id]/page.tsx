import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { IntegrationDetail } from '@/features/configure-integrations/connectors';

export const generateMetadata = () => screenMetadata('integrationDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('integrations:read');
  const { id } = await params;
  return <IntegrationDetail id={id} />;
}

import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { WebhookDetail } from '@/features/configure-integrations/access';

export const generateMetadata = () => screenMetadata('webhookDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('integrations:read');
  const { id } = await params;
  return <WebhookDetail id={id} />;
}

import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { EscalationChainBuilder } from '@/features/configure-notify/escalation';

export const generateMetadata = () => screenMetadata('escalationChainBuilder');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('notifications:read');
  const { id } = await params;
  return <EscalationChainBuilder id={id} />;
}

import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { EscalationChains } from '@/features/configure-notify/escalation';

export const generateMetadata = () => screenMetadata('escalationChains');

export default async function Page() {
  await requirePermission('notifications:read');
  return <EscalationChains />;
}

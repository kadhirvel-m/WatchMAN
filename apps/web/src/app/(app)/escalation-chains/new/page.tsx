import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { EscalationChainNew } from '@/features/configure-notify/escalation';

export const generateMetadata = () => screenMetadata('escalationChainNew');

export default async function Page() {
  await requirePermission('notifications:write');
  return <EscalationChainNew />;
}

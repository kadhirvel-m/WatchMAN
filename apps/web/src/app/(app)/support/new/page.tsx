import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { TicketNewView } from '@/features/org-support/ticket-new-view';

export const generateMetadata = () => screenMetadata('supportTicketNew');

export default async function Page() {
  await requirePermission('support:create');
  return <TicketNewView />;
}

import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { TicketsView } from '@/features/org-support/tickets-view';

export const generateMetadata = () => screenMetadata('supportTickets');

export default async function Page() {
  await requirePermission('support:read');
  return <TicketsView />;
}

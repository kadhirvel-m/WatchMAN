import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { TicketView } from '@/features/org-support/ticket-view';

export const generateMetadata = () => screenMetadata('supportTicket');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('support:read');
  const { id } = await params;
  return <TicketView id={id} />;
}

import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { SupportTicket } from '@/features/admin-support/support-desk';

export const generateMetadata = () => screenMetadata('supportDeskTicket');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('admin:support');
  const { id } = await params;
  return <SupportTicket id={id} />;
}

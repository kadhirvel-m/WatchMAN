import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { LeadDetail } from '@/features/dealer-leads/lead-detail';

export const generateMetadata = () => screenMetadata('dealerLead');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('dealer:leads');
  const { id } = await params;
  return <LeadDetail id={id} />;
}

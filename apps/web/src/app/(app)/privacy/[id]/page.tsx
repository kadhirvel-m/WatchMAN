import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PrivacyRequestDetailView } from '@/features/org-privacy/request-detail-view';

export const generateMetadata = () => screenMetadata('privacyRequestDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('privacy:read');
  const { id } = await params;
  return <PrivacyRequestDetailView id={id} />;
}

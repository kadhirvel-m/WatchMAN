import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { LegalHoldDetailView } from '@/features/org-legal/hold-detail-view';

export const generateMetadata = () => screenMetadata('legalHoldDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('legal_hold:read');
  const { id } = await params;
  return <LegalHoldDetailView id={id} />;
}

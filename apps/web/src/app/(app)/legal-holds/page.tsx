import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { LegalHoldsView } from '@/features/org-legal/holds-view';

export const generateMetadata = () => screenMetadata('legalHolds');

export default async function Page() {
  await requirePermission('legal_hold:read');
  return <LegalHoldsView />;
}

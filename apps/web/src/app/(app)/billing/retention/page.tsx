import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { RetentionView } from '@/features/org-billing/retention-view';

export const generateMetadata = () => screenMetadata('retentionTiers');

export default async function Page() {
  await requirePermission('billing:read');
  return <RetentionView />;
}

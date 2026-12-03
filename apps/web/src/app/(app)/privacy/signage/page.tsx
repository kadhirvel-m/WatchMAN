import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { SignageView } from '@/features/org-privacy/signage-view';

export const generateMetadata = () => screenMetadata('privacySignage');

export default async function Page() {
  await requirePermission('privacy:read');
  return <SignageView />;
}

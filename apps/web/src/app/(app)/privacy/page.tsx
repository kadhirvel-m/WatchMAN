import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PrivacyRequestsView } from '@/features/org-privacy/requests-view';

export const generateMetadata = () => screenMetadata('privacyRequests');

export default async function Page() {
  await requirePermission('privacy:read');
  return <PrivacyRequestsView />;
}

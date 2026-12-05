import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PrivacyRequestNewView } from '@/features/org-privacy/request-new-view';

export const generateMetadata = () => screenMetadata('privacyRequestNew');

export default async function Page() {
  await requirePermission('privacy:manage');
  return <PrivacyRequestNewView />;
}

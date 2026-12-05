import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { RegisterView } from '@/features/org-privacy/register-view';

export const generateMetadata = () => screenMetadata('privacyRegister');

export default async function Page() {
  await requirePermission('privacy:read');
  return <RegisterView />;
}

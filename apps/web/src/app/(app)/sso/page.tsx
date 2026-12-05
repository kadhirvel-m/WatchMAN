import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { SsoView } from '@/features/org-sso/sso-view';

export const generateMetadata = () => screenMetadata('singleSignOn');

export default async function Page() {
  await requirePermission('roles:manage');
  return <SsoView />;
}

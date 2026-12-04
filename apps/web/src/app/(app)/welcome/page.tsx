import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { WelcomeView } from '@/features/auth-shared-welcome/welcome-view';

export const generateMetadata = () => screenMetadata('firstRunWizard');

export default async function Page() {
  await requirePermission('sites:write');
  return <WelcomeView />;
}

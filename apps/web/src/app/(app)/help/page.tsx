import { screenMetadata } from '@/components/common/screen-placeholder';
import { requireSession } from '@/lib/auth/session';
import { HelpView } from '@/features/auth-shared-help/help-view';

export const generateMetadata = () => screenMetadata('helpCentre');

export default async function Page() {
  await requireSession();
  return <HelpView />;
}

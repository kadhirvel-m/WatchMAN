import { screenMetadata } from '@/components/common/screen-placeholder';
import { requireSession } from '@/lib/auth/session';
import { PrefsView } from '@/features/auth-shared-account/prefs-view';

export const generateMetadata = () => screenMetadata('myNotificationPrefs');

export default async function Page() {
  await requireSession();
  return <PrefsView />;
}

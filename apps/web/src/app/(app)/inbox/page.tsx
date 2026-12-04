import { screenMetadata } from '@/components/common/screen-placeholder';
import { requireSession } from '@/lib/auth/session';
import { InboxView } from '@/features/auth-shared-inbox/inbox-view';

export const generateMetadata = () => screenMetadata('notificationCentre');

export default async function Page() {
  await requireSession();
  return <InboxView />;
}

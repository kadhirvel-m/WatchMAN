import { screenMetadata } from '@/components/common/screen-placeholder';
import { requireSession } from '@/lib/auth/session';
import { ChangelogView } from '@/features/auth-shared-help/changelog-view';

export const generateMetadata = () => screenMetadata('changelog');

export default async function Page() {
  await requireSession();
  return <ChangelogView />;
}

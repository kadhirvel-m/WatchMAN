import { screenMetadata } from '@/components/common/screen-placeholder';
import { requireSession } from '@/lib/auth/session';
import { ProfileView } from '@/features/auth-shared-account/profile-view';

export const generateMetadata = () => screenMetadata('profile');

export default async function Page() {
  await requireSession();
  return <ProfileView />;
}

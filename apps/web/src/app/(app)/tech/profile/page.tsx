import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { TechProfile } from '@/features/tech-profile/profile-view';

export const generateMetadata = () => screenMetadata('techProfile');

export default async function Page() {
  await requirePermission('tech:surveys');
  return <TechProfile />;
}

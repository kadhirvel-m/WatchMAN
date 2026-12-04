import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AppearanceSearch } from '@/features/events/appearance-search';

export const generateMetadata = () => screenMetadata('appearanceSearch');

export default async function Page() {
  await requirePermission('events:read');
  return <AppearanceSearch />;
}

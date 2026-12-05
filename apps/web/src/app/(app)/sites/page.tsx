import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { SitesList } from '@/features/configure-sites/sites-list';

export const generateMetadata = () => screenMetadata('sites');

export default async function Page() {
  await requirePermission('sites:read');
  return <SitesList />;
}

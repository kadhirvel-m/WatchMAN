import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { SiteNewView } from '@/features/configure-sites/site-form';

export const generateMetadata = () => screenMetadata('siteNew');

export default async function Page() {
  await requirePermission('sites:write');
  return <SiteNewView />;
}

import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { SiteChecklists } from '@/features/configure-sites/site-extras';

export const generateMetadata = () => screenMetadata('siteChecklists');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('sites:read');
  const { id } = await params;
  return <SiteChecklists id={id} />;
}

import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { SiteBandwidth } from '@/features/configure-sites/site-extras';

export const generateMetadata = () => screenMetadata('siteBandwidth');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('sites:read');
  const { id } = await params;
  return <SiteBandwidth id={id} />;
}

import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { SiteEscrow } from '@/features/configure-sites/site-extras';

export const generateMetadata = () => screenMetadata('siteEscrow');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('sites:read');
  const { id } = await params;
  return <SiteEscrow id={id} />;
}

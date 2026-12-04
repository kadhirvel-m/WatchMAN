import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { SitePatrol } from '@/features/configure-sites/site-extras';

export const generateMetadata = () => screenMetadata('sitePatrol');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('sites:read');
  const { id } = await params;
  return <SitePatrol id={id} />;
}

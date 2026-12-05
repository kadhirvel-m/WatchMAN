import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { SiteEditView } from '@/features/configure-sites/site-form';

export const generateMetadata = () => screenMetadata('siteEdit');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('sites:write');
  const { id } = await params;
  return <SiteEditView id={id} />;
}

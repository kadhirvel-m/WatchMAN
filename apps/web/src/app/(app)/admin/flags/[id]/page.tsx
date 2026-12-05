import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { FlagDetail } from '@/features/admin-flags/flags-view';

export const generateMetadata = () => screenMetadata('featureFlagDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('admin:flags');
  const { id } = await params;
  return <FlagDetail id={id} />;
}

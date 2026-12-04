import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerDetail } from '@/features/admin-dealers/dealer-detail';

export const generateMetadata = () => screenMetadata('dealerDetailAdmin');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('admin:dealers');
  const { id } = await params;
  return <DealerDetail id={id} />;
}

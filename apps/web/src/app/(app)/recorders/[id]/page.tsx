import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { RecorderDetail } from '@/features/configure-devices/recorders';

export const generateMetadata = () => screenMetadata('recorderDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('cameras:read');
  const { id } = await params;
  return <RecorderDetail id={id} />;
}

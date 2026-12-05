import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { RecorderHealthView } from '@/features/configure-devices/recorders';

export const generateMetadata = () => screenMetadata('recorderHealth');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('cameras:read');
  const { id } = await params;
  return <RecorderHealthView id={id} />;
}

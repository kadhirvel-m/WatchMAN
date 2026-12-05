import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CameraCommissioning } from '@/features/tech-commissioning/commissioning-view';

export const generateMetadata = () => screenMetadata('cameraCommissioning');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('tech:checklist');
  const { id } = await params;
  return <CameraCommissioning id={id} />;
}

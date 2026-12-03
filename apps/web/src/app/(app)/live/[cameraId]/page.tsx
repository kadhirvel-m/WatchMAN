import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CameraLive } from '@/features/live/camera-live';

export const generateMetadata = () => screenMetadata('liveCamera');

export default async function Page({ params }: { params: Promise<{ cameraId: string }> }) {
  await requirePermission('cameras:live');
  const { cameraId } = await params;
  return <CameraLive cameraId={cameraId} />;
}

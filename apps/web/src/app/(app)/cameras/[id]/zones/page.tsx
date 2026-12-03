import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { ZoneEditorV2 } from '@/features/configure-zones/zone-editor-v2';

export const generateMetadata = () => screenMetadata('zoneEditor');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('zones:read');
  const { id } = await params;
  return <ZoneEditorV2 cameraId={id} />;
}

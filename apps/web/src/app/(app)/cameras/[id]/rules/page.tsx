import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { CameraRules } from '@/features/configure-rules/rules';

export const generateMetadata = () => screenMetadata('cameraRules');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('rules:read');
  const { id } = await params;
  return <CameraRules id={id} />;
}

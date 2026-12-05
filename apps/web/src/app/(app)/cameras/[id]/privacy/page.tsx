import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { PrivacyMasks } from '@/features/configure-devices/privacy';

export const generateMetadata = () => screenMetadata('privacyMasks');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('zones:read');
  const { id } = await params;
  return <PrivacyMasks id={id} />;
}

import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { CameraDiagnostics } from '@/features/configure-devices/cameras';

export const generateMetadata = () => screenMetadata('cameraDiagnostics');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('cameras:read');
  const { id } = await params;
  return <CameraDiagnostics id={id} />;
}

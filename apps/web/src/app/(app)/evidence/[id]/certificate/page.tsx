import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CertificateView } from '@/features/evidence/certificate-view';

export const generateMetadata = () => screenMetadata('evidenceCertificate');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('evidence:export');
  const { id } = await params;
  return <CertificateView id={id} />;
}

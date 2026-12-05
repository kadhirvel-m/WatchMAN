import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CertificatesView } from '@/features/insights/certificates-view';

export const generateMetadata = () => screenMetadata('insurerCertificates');

export default async function Page() {
  await requirePermission('reports:read');
  return <CertificatesView />;
}

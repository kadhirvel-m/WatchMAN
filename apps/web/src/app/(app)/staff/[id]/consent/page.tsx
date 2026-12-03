import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ConsentView } from '@/features/org-staff/consent-view';

export const generateMetadata = () => screenMetadata('staffConsent');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('staff:read');
  const { id } = await params;
  return <ConsentView id={id} />;
}

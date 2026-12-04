import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { WhatsappView } from '@/features/admin-ops/ops-views';

export const generateMetadata = () => screenMetadata('whatsappHealth');

export default async function Page() {
  await requirePermission('admin:health');
  return <WhatsappView />;
}

import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { EscrowView } from '@/features/operations/escrow-view';

export const generateMetadata = () => screenMetadata('evidenceEscrow');

export default async function Page() {
  await requirePermission('clips:view');
  return <EscrowView />;
}

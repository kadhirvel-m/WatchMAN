import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerTraining } from '@/features/dealer-training/training-view';

export const generateMetadata = () => screenMetadata('dealerTraining');

export default async function Page() {
  await requirePermission('dealer:leads');
  return <DealerTraining />;
}

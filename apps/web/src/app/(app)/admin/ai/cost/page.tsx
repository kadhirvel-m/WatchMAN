import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AiCostView } from '@/features/admin-ai/ai-cost-view';

export const generateMetadata = () => screenMetadata('aiCost');

export default async function Page() {
  await requirePermission('admin:ai');
  return <AiCostView />;
}

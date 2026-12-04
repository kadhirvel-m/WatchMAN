import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AiProvidersView } from '@/features/admin-ai/ai-providers-view';

export const generateMetadata = () => screenMetadata('aiProviders');

export default async function Page() {
  await requirePermission('admin:ai');
  return <AiProvidersView />;
}

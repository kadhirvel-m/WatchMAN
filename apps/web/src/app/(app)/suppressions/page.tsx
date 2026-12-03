import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { SuppressionsView } from '@/features/configure-rules/rule-lab';

export const generateMetadata = () => screenMetadata('suppressions');

export default async function Page() {
  await requirePermission('rules:read');
  return <SuppressionsView />;
}

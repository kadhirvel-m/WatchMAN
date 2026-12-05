import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { RuleCatalogView } from '@/features/admin-rules/rule-catalog-view';

export const generateMetadata = () => screenMetadata('ruleCatalog');

export default async function Page() {
  await requirePermission('admin:flags');
  return <RuleCatalogView />;
}

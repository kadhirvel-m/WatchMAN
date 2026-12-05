import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { ExceptionRules } from '@/features/configure-integrations/connectors';

export const generateMetadata = () => screenMetadata('exceptionRules');

export default async function Page() {
  await requirePermission('integrations:read');
  return <ExceptionRules />;
}

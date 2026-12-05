import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { RulePacksV2 } from '@/features/configure-rules/rules';

export const generateMetadata = () => screenMetadata('rulePacks');

export default async function Page() {
  await requirePermission('rules:read');
  return <RulePacksV2 />;
}

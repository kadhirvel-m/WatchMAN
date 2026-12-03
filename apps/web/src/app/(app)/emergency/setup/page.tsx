import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { RobberyModeSetup } from '@/features/configure-emergency/emergency';

export const generateMetadata = () => screenMetadata('robberyMode');

export default async function Page() {
  await requirePermission('emergency:read');
  return <RobberyModeSetup />;
}

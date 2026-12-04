import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { Deterrence } from '@/features/configure-devices/bl';

export const generateMetadata = () => screenMetadata('deterrence');

export default async function Page() {
  await requirePermission('cameras:read');
  return <Deterrence />;
}

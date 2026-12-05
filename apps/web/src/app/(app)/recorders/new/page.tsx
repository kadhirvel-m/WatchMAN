import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { RecorderNew } from '@/features/configure-devices/recorders';

export const generateMetadata = () => screenMetadata('recorderNew');

export default async function Page() {
  await requirePermission('cameras:write');
  return <RecorderNew />;
}

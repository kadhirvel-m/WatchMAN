import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('maintenanceNew');

export default function Page() {
  return <ScreenPlaceholder area="admin" screen="maintenanceNew" />;
}

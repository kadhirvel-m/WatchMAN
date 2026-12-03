import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('roles');

export default function Page() {
  return <ScreenPlaceholder area="org" screen="roles" />;
}

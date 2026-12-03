import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('changelog');

export default function Page() {
  return <ScreenPlaceholder area="auth-shared" screen="changelog" />;
}

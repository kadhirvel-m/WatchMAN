import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('forgotPassword');

export default function Page() {
  return <ScreenPlaceholder area="auth-shared" screen="forgotPassword" />;
}

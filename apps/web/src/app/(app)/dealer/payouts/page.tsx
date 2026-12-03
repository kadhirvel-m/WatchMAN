import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('dealerPayouts');

export default function Page() {
  return <ScreenPlaceholder area="dealer-tech" screen="dealerPayouts" />;
}

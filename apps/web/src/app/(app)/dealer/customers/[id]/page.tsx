import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('dealerCustomer');

export default function Page() {
  return <ScreenPlaceholder area="dealer-tech" screen="dealerCustomer" />;
}

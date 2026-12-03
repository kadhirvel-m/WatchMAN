import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('dealerCustomers');

export default function Page() {
  return <ScreenPlaceholder area="dealer-tech" screen="dealerCustomers" />;
}

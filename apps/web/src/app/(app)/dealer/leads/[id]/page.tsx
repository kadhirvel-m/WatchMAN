import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('dealerLead');

export default function Page() {
  return <ScreenPlaceholder area="dealer-tech" screen="dealerLead" />;
}

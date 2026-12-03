import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('legalHoldDetail');

export default function Page() {
  return <ScreenPlaceholder area="org" screen="legalHoldDetail" />;
}

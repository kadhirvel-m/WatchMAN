import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('siteBandwidth');

export default function Page() {
  return <ScreenPlaceholder area="configure" screen="siteBandwidth" />;
}

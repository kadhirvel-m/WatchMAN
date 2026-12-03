import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('shipments');

export default function Page() {
  return <ScreenPlaceholder area="monitor" screen="shipments" />;
}

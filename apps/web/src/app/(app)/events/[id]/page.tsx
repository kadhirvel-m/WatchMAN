import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('eventDetail');

export default function Page() {
  return <ScreenPlaceholder area="monitor" screen="eventDetail" />;
}

import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('installChecklist');

export default function Page() {
  return <ScreenPlaceholder area="dealer-tech" screen="installChecklist" />;
}

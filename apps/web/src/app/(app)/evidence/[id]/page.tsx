import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('evidencePack');

export default function Page() {
  return <ScreenPlaceholder area="monitor" screen="evidencePack" />;
}

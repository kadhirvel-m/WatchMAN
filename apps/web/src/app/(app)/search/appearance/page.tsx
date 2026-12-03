import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('appearanceSearch');

export default function Page() {
  return <ScreenPlaceholder area="monitor" screen="appearanceSearch" />;
}

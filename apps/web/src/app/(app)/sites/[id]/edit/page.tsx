import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('siteEdit');

export default function Page() {
  return <ScreenPlaceholder area="configure" screen="siteEdit" />;
}

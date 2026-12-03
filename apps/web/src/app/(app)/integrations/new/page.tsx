import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('integrationNew');

export default function Page() {
  return <ScreenPlaceholder area="configure" screen="integrationNew" />;
}

import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('invoices');

export default function Page() {
  return <ScreenPlaceholder area="org" screen="invoices" />;
}

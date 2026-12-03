import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('supportTickets');

export default function Page() {
  return <ScreenPlaceholder area="org" screen="supportTickets" />;
}

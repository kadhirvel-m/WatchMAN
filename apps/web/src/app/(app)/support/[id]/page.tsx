import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('supportTicket');

export default function Page() {
  return <ScreenPlaceholder area="org" screen="supportTicket" />;
}

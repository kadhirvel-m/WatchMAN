import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('whatsappRecipients');

export default function Page() {
  return <ScreenPlaceholder area="configure" screen="whatsappRecipients" />;
}

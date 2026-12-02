import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { Button, EmptyState } from '@/components/ui';

export default function Unsupported() {
  const { t } = useTranslation();
  const { signOut } = useAuth();
  return (
    <EmptyState
      title={t('mode.unsupportedTitle')}
      body={t('mode.unsupportedBody')}
      action={<Button label={t('auth.signOut')} variant="secondary" onPress={() => void signOut()} />}
    />
  );
}

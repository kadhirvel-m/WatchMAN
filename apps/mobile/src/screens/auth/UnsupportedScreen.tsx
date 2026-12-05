import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/ds/Button';
import { Icon, I } from '@/ds/icons';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';

export function UnsupportedScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { signOut } = useAuth();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14, backgroundColor: c.background }} testID="unsupported">
      <Icon as={I.Monitor} size={40} color={c.primary} />
      <Text variant="title" center>{t('mode.unsupportedTitle')}</Text>
      <Text variant="body" tone="muted" center>{t('mode.unsupportedBody')}</Text>
      <Button label={t('auth.signOut')} variant="secondary" onPress={() => void signOut()} />
    </View>
  );
}

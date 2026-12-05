import { useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/ds/Button';
import { I } from '@/ds/icons';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { BrandMark } from '@/wm/Brand';

export function LockScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { unlock, signOut } = useAuth();
  const [failed, setFailed] = useState(false);
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16, backgroundColor: c.background }} testID="lock">
      <BrandMark size={64} />
      <Text variant="title" center>{t('lock.title')}</Text>
      <Text variant="body" tone="muted" center>{t('lock.body')}</Text>
      {failed ? <Text variant="label" tone="danger" accessibilityLiveRegion="assertive">{t('lock.failed')}</Text> : null}
      <Button label={t('lock.unlock')} icon={I.Fingerprint} variant="primary" size="lg" onPress={() => void unlock(t('lock.prompt'), t('common.cancel')).then((ok) => setFailed(!ok))} testID="unlock" />
      <Button label={t('auth.signOut')} variant="ghost" onPress={() => void signOut()} />
    </View>
  );
}

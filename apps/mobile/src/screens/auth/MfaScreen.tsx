/** Second factor (TOTP, AAL2) — required for owners before money/evidence actions. */
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { AuthError } from '@/auth/backend';
import { getConfig } from '@/config/env';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { OtpInput } from '@/ds/controls';
import { Icon, I } from '@/ds/icons';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';

export function MfaScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { verifyMfa, signOut } = useAuth();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await verifyMfa(code);
    } catch (e) {
      setError(e instanceof AuthError ? `auth.errors.${e.code}` : 'auth.errors.unknown');
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView style={{ backgroundColor: c.background }} contentContainerStyle={{ padding: 24, paddingTop: insets.top + 40, gap: 20 }} keyboardShouldPersistTaps="handled" testID="mfa">
      <View style={{ width: 56, height: 56, borderRadius: 14, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
        <Icon as={I.ShieldCheck} size={28} color={c.primary} />
      </View>
      <View style={{ gap: 6 }}>
        <Text variant="title">{t('mfa.title')}</Text>
        <Text variant="body" tone="muted">{t('mfa.body')}</Text>
      </View>
      <OtpInput value={code} onChange={setCode} label={t('mfa.codeLabel')} testID="mfa-otp" />
      {error ? <Banner inline tone="danger" icon={I.CircleAlert} title={t(error)} testID="mfa-error" /> : null}
      <Button label={t('mfa.verify')} variant="primary" size="lg" full loading={busy} disabled={code.length !== 6} onPress={() => void submit()} testID="mfa-verify" />
      <Text variant="caption" tone="muted">{t('mfa.lost')}</Text>
      {getConfig().mock ? <Text variant="caption" tone="gold">{t('mfa.mockHint')}</Text> : null}
      <Button label={t('mfa.useOther')} variant="ghost" onPress={() => void signOut()} />
    </ScrollView>
  );
}

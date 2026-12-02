import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { AuthError, normalisePhone } from '@/auth/backend';
import { Button, Row, T } from '@/components/ui';
import { getConfig } from '@/config/env';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

type Method = 'phone' | 'email';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function errorKey(e: unknown): string {
  return e instanceof AuthError ? `auth.errors.${e.code}` : 'auth.errors.unknown';
}

export function LoginScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const auth = useAuth();
  const [method, setMethod] = useState<Method>('phone');
  const [phone, setPhone] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorKey(e));
    } finally {
      setBusy(false);
    }
  };

  const inputStyle = [styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.surface }];

  return (
    <KeyboardAvoidingView style={[styles.flex, { backgroundColor: colors.bg }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <T variant="title">WatchMAN</T>
        <T muted>{t('auth.tagline')}</T>
        {getConfig().mock ? <T variant="caption" style={{ color: colors.warning }}>{t('auth.mockHint')}</T> : null}
        <Row>
          <Button label={t('auth.phone')} variant={method === 'phone' ? 'primary' : 'secondary'} onPress={() => setMethod('phone')} style={styles.flex} />
          <Button label={t('auth.email')} variant={method === 'email' ? 'primary' : 'secondary'} onPress={() => setMethod('email')} style={styles.flex} />
        </Row>

        {method === 'phone' && !sentTo ? (
          <>
            <T nativeID="phoneLabel">{t('auth.phoneLabel')}</T>
            <TextInput
              value={phone}
              onChangeText={setPhone}
              keyboardType="phone-pad"
              autoComplete="tel"
              textContentType="telephoneNumber"
              placeholder="+91 98xxxxxxxx"
              placeholderTextColor={colors.textMuted}
              accessibilityLabel={t('auth.phoneLabel')}
              style={inputStyle}
              maxLength={16}
            />
            <Button
              label={t('auth.sendCode')}
              busy={busy}
              onPress={() =>
                void run(async () => {
                  const p = normalisePhone(phone);
                  if (!p) throw new AuthError('invalid_phone');
                  await auth.sendPhoneOtp(p);
                  setSentTo(p);
                })
              }
            />
          </>
        ) : null}

        {method === 'phone' && sentTo ? (
          <>
            <T>{t('auth.codeSent', { last4: sentTo.slice(-4) })}</T>
            <TextInput
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad"
              autoComplete="sms-otp"
              textContentType="oneTimeCode"
              accessibilityLabel={t('auth.codeLabel')}
              placeholder="123456"
              placeholderTextColor={colors.textMuted}
              style={inputStyle}
              maxLength={6}
            />
            <Button label={t('auth.verify')} busy={busy} disabled={code.length !== 6} onPress={() => void run(() => auth.verifyPhoneOtp(sentTo, code))} />
            <Button label={t('auth.changeNumber')} variant="ghost" onPress={() => { setSentTo(null); setCode(''); }} />
          </>
        ) : null}

        {method === 'email' ? (
          <>
            <TextInput
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              textContentType="username"
              accessibilityLabel={t('auth.emailLabel')}
              placeholder={t('auth.emailLabel')}
              placeholderTextColor={colors.textMuted}
              style={inputStyle}
            />
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="password"
              textContentType="password"
              accessibilityLabel={t('auth.passwordLabel')}
              placeholder={t('auth.passwordLabel')}
              placeholderTextColor={colors.textMuted}
              style={inputStyle}
            />
            <Button
              label={t('auth.signIn')}
              busy={busy}
              disabled={!EMAIL.test(email.trim()) || password.length === 0}
              onPress={() => void run(() => auth.signInWithEmail(email.trim(), password))}
            />
          </>
        ) : null}

        {error ? (
          <T accessibilityRole="alert" style={{ color: colors.danger }}>
            {t(error)}
          </T>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export function LockScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { unlock, signOut } = useAuth();
  const [failed, setFailed] = useState(false);
  return (
    <ScrollView contentContainerStyle={[styles.body, styles.center, { backgroundColor: colors.bg, flexGrow: 1 }]}>
      <T variant="title">{t('lock.title')}</T>
      <T muted>{t('lock.body')}</T>
      <Button label={t('lock.unlock')} onPress={() => void unlock(t('lock.prompt'), t('common.cancel')).then((ok) => setFailed(!ok))} testID="unlock" />
      {failed ? <T accessibilityRole="alert" style={{ color: colors.danger }}>{t('lock.failed')}</T> : null}
      <Button label={t('auth.signOut')} variant="ghost" onPress={() => void signOut()} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.xl, gap: spacing.md, paddingTop: 80 },
  center: { justifyContent: 'center' },
  input: { minHeight: MIN_TOUCH, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, fontSize: 16 },
});

/**
 * Sign-in: phone OTP (primary — most shop owners) or email + password. Two steps for phone
 * (number → 6-digit code). Errors are specific and recoverable; the language switch is on
 * this screen because many users are Tamil-first.
 */
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { AuthError, normalisePhone } from '@/auth/backend';
import { getConfig } from '@/config/env';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { OtpInput, Segmented, TextField } from '@/ds/controls';
import { I } from '@/ds/icons';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { useIsOnline } from '@/offline/network';
import { useSettings } from '@/settings/store';
import { BrandLockup } from '@/wm/Brand';

type Method = 'phone' | 'email';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const errorKey = (e: unknown) => (e instanceof AuthError ? `auth.errors.${e.code}` : 'auth.errors.unknown');

export function LanguageToggle() {
  const { i18n } = useTranslation();
  const { c } = useTheme();
  const setLanguage = useSettings((s) => s.setLanguage);
  return (
    <View style={{ flexDirection: 'row', borderWidth: 1, borderColor: c.border, borderRadius: 8, overflow: 'hidden' }} accessibilityRole="radiogroup">
      {(['en', 'ta'] as const).map((l) => {
        const on = i18n.language === l;
        return (
          <Pressable
            key={l}
            onPress={() => setLanguage(l)}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={l === 'en' ? 'English' : 'தமிழ்'}
            style={{ minHeight: 36, minWidth: 64, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? c.accent : 'transparent' }}
            testID={`lang-${l}`}
          >
            <Text variant="label" weight="600" tone={on ? 'primary' : 'muted'}>{l === 'en' ? 'English' : 'தமிழ்'}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function SignInScreen() {
  const { t } = useTranslation();
  const { c, compact } = useTheme();
  const insets = useSafeAreaInsets();
  const auth = useAuth();
  const online = useIsOnline();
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

  const sendCode = () =>
    run(async () => {
      const p = normalisePhone(phone);
      if (!p) throw new AuthError('invalid_phone');
      await auth.sendPhoneOtp(p);
      setSentTo(p);
      setCode('');
    });
  const verify = () => run(() => auth.verifyPhoneOtp(sentTo!, code));
  const emailSignIn = () =>
    run(async () => {
      if (!EMAIL.test(email.trim())) throw new AuthError('invalid_credentials');
      await auth.signInWithEmail(email.trim(), password);
    });

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.background }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, padding: compact ? 16 : 24, paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24, gap: 20 }} keyboardShouldPersistTaps="handled" testID="sign-in">
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
          <LanguageToggle />
        </View>
        <View style={{ gap: 18, marginTop: compact ? 8 : 28 }}>
          <BrandLockup size={44} />
          <View style={{ gap: 6 }}>
            <Text variant="display">{t('auth.welcome')}</Text>
            <Text variant="body" tone="muted">{t('auth.tagline')}</Text>
          </View>
        </View>

        {!online ? <Banner inline tone="warning" icon={I.WifiOff} title={t('auth.offline')} /> : null}

        <View style={{ gap: 16, padding: 16, borderRadius: 14, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface }}>
          {!sentTo ? (
            <Segmented<Method>
              value={method}
              onChange={(m) => {
                setMethod(m);
                setError(null);
              }}
              options={[
                { value: 'phone', label: t('auth.phone'), icon: I.Smartphone },
                { value: 'email', label: t('auth.email'), icon: I.Mail },
              ]}
              testID="method"
            />
          ) : null}

          {method === 'phone' && !sentTo ? (
            <>
              <TextField
                label={t('auth.phoneLabel')}
                hint={t('auth.phoneHint')}
                value={phone}
                onChangeText={setPhone}
                keyboardType="phone-pad"
                autoComplete="tel"
                textContentType="telephoneNumber"
                placeholder="+91 98765 43210"
                maxLength={16}
                icon={I.Phone}
                testID="phone-input"
                onSubmitEditing={() => void sendCode()}
              />
              <Button label={t('auth.sendCode')} variant="primary" size="lg" full loading={busy} disabled={!phone.trim()} onPress={() => void sendCode()} testID="send-code" />
            </>
          ) : null}

          {method === 'phone' && sentTo ? (
            <>
              <View style={{ gap: 4 }}>
                <Text variant="h2">{t('auth.enterCode')}</Text>
                <Text variant="body" tone="muted" accessibilityLiveRegion="polite">{t('auth.codeSent', { last4: sentTo.slice(-4) })}</Text>
              </View>
              <OtpInput value={code} onChange={setCode} label={t('auth.codeLabel')} testID="otp" />
              <Button label={t('auth.verify')} variant="primary" size="lg" full loading={busy} disabled={code.length !== 6} onPress={() => void verify()} testID="verify" />
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <Button label={t('auth.changeNumber')} variant="ghost" size="sm" onPress={() => setSentTo(null)} />
                <Button label={t('auth.resend')} variant="ghost" size="sm" icon={I.RotateCcw} onPress={() => void sendCode()} />
              </View>
            </>
          ) : null}

          {method === 'email' ? (
            <>
              <TextField label={t('auth.emailLabel')} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" textContentType="username" icon={I.Mail} testID="email-input" />
              <TextField label={t('auth.passwordLabel')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" textContentType="password" icon={I.KeyRound} testID="password-input" onSubmitEditing={() => void emailSignIn()} />
              <Button label={t('auth.signIn')} variant="primary" size="lg" full loading={busy} disabled={!email || !password} onPress={() => void emailSignIn()} testID="email-sign-in" />
            </>
          ) : null}

          {error ? <Banner inline tone="danger" icon={I.CircleAlert} title={t(error)} testID="auth-error" /> : null}
        </View>

        {getConfig().mock ? (
          <View style={{ flexDirection: 'row', gap: 8, padding: 12, borderRadius: 10, backgroundColor: c.goldMuted, borderWidth: 1, borderColor: c.goldSolid + '55' }}>
            <Text variant="caption" tone="gold" style={{ flex: 1 }}>{t('auth.mockHint')}</Text>
          </View>
        ) : null}
        <View style={{ flex: 1 }} />
        <Text variant="caption" tone="faint" center>{t('auth.legal')}</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

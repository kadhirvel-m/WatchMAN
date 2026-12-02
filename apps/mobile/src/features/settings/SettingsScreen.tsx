import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi, SEVERITIES, type NotificationPrefs } from '@/api';
import { useAuth } from '@/auth/AuthProvider';
import { biometricAvailability } from '@/auth/biometric';
import { Button, Card, Row, T } from '@/components/ui';
import { initI18n } from '@/i18n';
import { useSettings, type Language, type ThemePref } from '@/settings/store';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function ToggleRow({ label, value, onChange, disabled, testID }: { label: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean; testID?: string }) {
  return (
    <Row style={styles.between}>
      <T style={styles.flex}>{label}</T>
      <Switch value={value} onValueChange={onChange} disabled={disabled} accessibilityLabel={label} testID={testID} style={styles.switch} />
    </Row>
  );
}

function NotificationPrefsCard() {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['prefs'], queryFn: () => getApi().getNotificationPrefs() });
  const [edited, setDraft] = useState<NotificationPrefs | null>(null);
  const draft = edited ?? q.data ?? null;
  const save = useMutation({
    mutationFn: (p: NotificationPrefs) => getApi().putNotificationPrefs(p),
    onSuccess: (p) => qc.setQueryData(['prefs'], p),
  });
  if (!draft) return <Card><T muted>{q.isError ? t('errors.title') : t('common.loading')}</T></Card>;
  const qh = draft.quiet_hours;
  const valid = !qh.enabled || (HHMM.test(qh.start) && HHMM.test(qh.end));
  return (
    <Card>
      <T variant="heading">{t('settings.notifications')}</T>
      <ToggleRow label={t('settings.pushEnabled')} value={draft.push_enabled} onChange={(v) => setDraft({ ...draft, push_enabled: v })} />
      <T>{t('settings.minSeverity')}</T>
      <Row style={styles.wrap}>
        {SEVERITIES.filter((s) => s !== 'critical').map((s) => (
          <Button key={s} label={t(`severity.${s}`)} variant={draft.min_push_severity === s ? 'primary' : 'secondary'} onPress={() => setDraft({ ...draft, min_push_severity: s })} />
        ))}
      </Row>
      <ToggleRow label={t('settings.quietHours')} value={qh.enabled} onChange={(v) => setDraft({ ...draft, quiet_hours: { ...qh, enabled: v } })} />
      {qh.enabled ? (
        <Row>
          {(['start', 'end'] as const).map((k) => (
            <View key={k} style={styles.flex}>
              <T variant="caption" muted>{t(`settings.quiet.${k}`)}</T>
              <TextInput
                value={qh[k]}
                onChangeText={(v) => setDraft({ ...draft, quiet_hours: { ...qh, [k]: v } })}
                accessibilityLabel={t(`settings.quiet.${k}`)}
                placeholder="22:00"
                keyboardType="numbers-and-punctuation"
                maxLength={5}
                style={[styles.input, { color: colors.text, borderColor: HHMM.test(qh[k]) ? colors.border : colors.danger }]}
              />
            </View>
          ))}
        </Row>
      ) : null}
      <T variant="caption" muted>{t('settings.criticalAlwaysDelivered')}</T>
      {!valid ? <T accessibilityRole="alert" style={{ color: colors.danger }}>{t('settings.quiet.invalid')}</T> : null}
      <Button
        label={t('common.save')}
        disabled={!valid}
        busy={save.isPending}
        onPress={() => save.mutate({ ...draft, locale: i18n.language === 'ta' ? 'ta' : 'en' })}
      />
      {save.isSuccess ? <T accessibilityLiveRegion="polite" style={{ color: colors.success }}>{t('common.saved')}</T> : null}
      {save.isError ? <T accessibilityRole="alert" style={{ color: colors.danger }}>{t('errors.saveFailed')}</T> : null}
    </Card>
  );
}

export function SettingsScreen({ showNotificationPrefs = true }: { showNotificationPrefs?: boolean }) {
  const { t } = useTranslation();
  const { me, selection, switchMode, signOut } = useAuth();
  const s = useSettings();
  const [bio, setBio] = useState({ available: false, enrolled: false });
  useEffect(() => {
    void biometricAvailability().then(setBio);
  }, []);

  const setLanguage = (l: Language) => {
    s.setLanguage(l);
    initI18n(l);
  };

  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Card>
        <T variant="heading">{t('settings.language')}</T>
        <Row>
          <Button label="English" variant={(s.language ?? 'en') === 'en' ? 'primary' : 'secondary'} onPress={() => setLanguage('en')} style={styles.flex} testID="lang-en" />
          <Button label="தமிழ்" variant={s.language === 'ta' ? 'primary' : 'secondary'} onPress={() => setLanguage('ta')} style={styles.flex} testID="lang-ta" />
        </Row>
      </Card>
      <Card>
        <T variant="heading">{t('settings.theme')}</T>
        <Row>
          {(['system', 'light', 'dark'] as ThemePref[]).map((th) => (
            <Button key={th} label={t(`settings.themes.${th}`)} variant={s.theme === th ? 'primary' : 'secondary'} onPress={() => s.setTheme(th)} style={styles.flex} />
          ))}
        </Row>
      </Card>
      <Card>
        <T variant="heading">{t('settings.security')}</T>
        <ToggleRow
          label={t('settings.biometric')}
          value={s.biometricEnabled}
          onChange={s.setBiometricEnabled}
          disabled={!bio.available || !bio.enrolled}
          testID="biometric-toggle"
        />
        {!bio.available || !bio.enrolled ? <T variant="caption" muted>{t('settings.biometricUnavailable')}</T> : null}
      </Card>
      {me && me.sites.length > 1 ? (
        <Card>
          <T variant="heading">{t('settings.site')}</T>
          {me.sites.map((site) => (
            <Button key={site.site_id} label={site.name} variant={s.activeSiteId === site.site_id ? 'primary' : 'secondary'} onPress={() => s.setActiveSiteId(site.site_id)} />
          ))}
          <Button label={t('settings.allSites')} variant={s.activeSiteId === null ? 'primary' : 'secondary'} onPress={() => s.setActiveSiteId(null)} />
        </Card>
      ) : null}
      {showNotificationPrefs ? <NotificationPrefsCard /> : null}
      {selection?.kind === 'mode' && selection.available.length > 1 ? (
        <Card>
          <T variant="heading">{t('settings.mode')}</T>
          {selection.available.map((m) => (
            <Button key={m} label={t(`mode.${m}`)} variant={selection.mode === m ? 'primary' : 'secondary'} onPress={() => switchMode(m)} />
          ))}
        </Card>
      ) : null}
      <Button label={t('auth.signOut')} variant="secondary" onPress={() => void signOut()} testID="sign-out" />
      {me ? <T variant="caption" muted style={styles.center}>{t('settings.signedInAs', { name: me.display_name })}</T> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  between: { justifyContent: 'space-between', minHeight: MIN_TOUCH },
  flex: { flex: 1 },
  wrap: { flexWrap: 'wrap' },
  switch: { minWidth: MIN_TOUCH },
  input: { minHeight: MIN_TOUCH, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md },
  center: { textAlign: 'center' },
});

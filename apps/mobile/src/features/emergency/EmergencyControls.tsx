import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi, type ToggleAction } from '@/api';
import { useAuth } from '@/auth/AuthProvider';
import { hasPermission, type Permission } from '@/auth/roles';
import { Button, Card, EmptyState, ErrorView, Loading, Row, T } from '@/components/ui';
import { formatIst } from '@/lib/time';
import { useSettings } from '@/settings/store';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

const DURATIONS = [1, 4, 12] as const;

export function EmergencyControls() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { me } = useAuth();
  const qc = useQueryClient();
  const activeSiteId = useSettings((s) => s.activeSiteId);
  const siteId = activeSiteId ?? me?.sites[0]?.site_id ?? null;
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState<(typeof DURATIONS)[number]>(1);

  const scope = siteId;
  const state = useQuery({ queryKey: ['emergencyState', siteId], queryFn: () => getApi().emergencyState(siteId!), enabled: !!siteId });
  type Op = { kind: 'start' | 'end'; action: ToggleAction };
  const act = useMutation({
    // POST /emergency starts a control (auto-expiring); DELETE /emergency/{id} ends it early.
    mutationFn: async (op: Op) => {
      if (op.kind === 'start') {
        await getApi().startEmergency({ action: op.action, scope: 'site', site_id: siteId!, reason: reason.trim(), duration_minutes: hours * 60 });
      } else {
        const id = state.data?.ids[op.action];
        if (id) await getApi().endEmergency(id, reason.trim());
      }
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['emergencyState', siteId] }),
  });

  const can = (p: Permission) => hasPermission(me, p);
  const anyAllowed = can('emergency:mute') || can('emergency:pause') || can('emergency:lockdown');
  if (!anyAllowed) return <EmptyState title={t('emergency.notAllowed')} body={t('emergency.notAllowedBody')} />;
  if (!scope) return <EmptyState title={t('common.noSite')} />;
  if (state.isPending) return <Loading />;
  if (state.isError || !state.data) return <ErrorView error={state.error} onRetry={() => void state.refetch()} />;

  const s = state.data;
  const reasonOk = reason.trim().length >= 3;
  const controls: { perm: Permission; on: boolean; action: ToggleAction; key: string }[] = [
    { perm: 'emergency:mute', on: s.muted, action: 'mute', key: 'mute' },
    { perm: 'emergency:pause', on: s.analysis_paused, action: 'pause_analysis', key: 'pause' },
    { perm: 'emergency:lockdown', on: s.lockdown, action: 'lockdown', key: 'lockdown' },
  ];

  return (
    <ScrollView contentContainerStyle={styles.body}>
      <T variant="title">{t('emergency.title')}</T>
      <T muted>{t('emergency.explain')}</T>
      {s.until ? <T muted>{t('emergency.until', { at: formatIst(s.until) })}</T> : null}

      <T variant="heading" nativeID="reasonLabel">{t('emergency.reason')}</T>
      <TextInput
        value={reason}
        onChangeText={setReason}
        placeholder={t('emergency.reasonPlaceholder')}
        placeholderTextColor={colors.textMuted}
        accessibilityLabel={t('emergency.reason')}
        accessibilityLabelledBy="reasonLabel"
        maxLength={200}
        style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.surface }]}
      />
      <T variant="heading">{t('emergency.duration')}</T>
      <Row>
        {DURATIONS.map((h) => (
          <Button key={h} label={t('emergency.hours', { count: h })} variant={hours === h ? 'primary' : 'secondary'} onPress={() => setHours(h)} style={styles.flex} />
        ))}
      </Row>

      {controls.map((c) => (
        <Card key={c.key}>
          <T variant="heading">{t(`emergency.${c.key}.title`)}</T>
          <T muted>{t(`emergency.${c.key}.body`)}</T>
          <T testID={`emergency-${c.key}-state`} style={{ fontWeight: '700', color: c.on ? colors.danger : colors.success }}>
            {c.on ? t('emergency.on') : t('emergency.off')}
          </T>
          {can(c.perm) ? (
            <Button
              label={c.on ? t(`emergency.${c.key}.disable`) : t(`emergency.${c.key}.enable`)}
              variant={c.on ? 'secondary' : 'danger'}
              disabled={!reasonOk}
              hint={!reasonOk ? t('emergency.reasonRequired') : undefined}
              busy={act.isPending && act.variables?.action === c.action}
              onPress={() => act.mutate({ kind: c.on ? 'end' : 'start', action: c.action })}
            />
          ) : (
            <T muted>{t('emergency.noPermission')}</T>
          )}
        </Card>
      ))}
      {act.isError ? <T accessibilityRole="alert" style={{ color: colors.danger }}>{t('emergency.failed')}</T> : null}
      <View style={{ height: spacing.xl }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md },
  input: { minHeight: MIN_TOUCH, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md },
  flex: { flex: 1 },
});

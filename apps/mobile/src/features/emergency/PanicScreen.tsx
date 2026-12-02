/**
 * PANIC / SOS. Hold for 3 s → POST /emergency/panic (Idempotency-Key, retried) →
 * gateway starts the call chain and 2-min clips from all cameras. The screen
 * then polls the panic status and shows who is being called. If the request
 * cannot be delivered (offline / failure) the user is immediately offered a
 * direct 112 call — the app never leaves the user without a path to help.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Linking, ScrollView, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi, type Panic, type PanicCallee } from '@/api';
import { useAuth } from '@/auth/AuthProvider';
import { hasPermission } from '@/auth/roles';
import { HoldToConfirmButton } from '@/components/HoldToConfirmButton';
import { Button, Card, Row, T } from '@/components/ui';
import { newId } from '@/lib/id';
import { useIsOnline } from '@/offline/network';
import { useSettings } from '@/settings/store';
import { reportError } from '@/telemetry/errorReporter';
import { spacing, useTheme } from '@/theme';

export const EMERGENCY_NUMBER = '112';
const TERMINAL: Panic['status'][] = ['cancelled', 'expired'];

function useElapsed(since: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [since]);
  return since ? Math.max(0, Math.floor((now - Date.parse(since)) / 1000)) : 0;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function PanicScreen({ holdMs = 3000 }: { holdMs?: number }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { me } = useAuth();
  const online = useIsOnline();
  const qc = useQueryClient();
  const activeSiteId = useSettings((s) => s.activeSiteId);
  const sites = me?.sites ?? [];
  // Derived (not initial state) because the profile may still be loading on first render.
  const [chosenSiteId, setSiteId] = useState<string | null>(null);
  const siteId = chosenSiteId ?? activeSiteId ?? sites[0]?.site_id ?? null;
  const [panicId, setPanicId] = useState<string | null>(null);
  const [triggeredAt, setTriggeredAt] = useState<string | null>(null);
  const idemKey = useRef<string | null>(null);

  const trigger = useMutation({
    mutationFn: (sid: string) => {
      idemKey.current ??= newId();
      return getApi().triggerPanic(sid, idemKey.current);
    },
    // Emergency must go out even if React Query thinks we're offline; the client handles retries.
    networkMode: 'always',
    onSuccess: (p) => {
      setPanicId(p.panic_id);
      setTriggeredAt(p.created_at);
    },
    onError: (e) => reportError(e, { where: 'panic.trigger' }),
  });

  const status = useQuery({
    queryKey: ['panic', panicId],
    queryFn: () => getApi().getPanic(panicId!),
    enabled: !!panicId,
    initialData: trigger.data,
    refetchInterval: (q) => (q.state.data && TERMINAL.includes(q.state.data.status) ? false : 3000),
  });

  const cancel = useMutation({
    mutationFn: () => getApi().cancelPanic(panicId!, 'user_cancelled'),
    onSuccess: (p) => qc.setQueryData(['panic', p.panic_id], p),
  });

  const elapsed = useElapsed(triggeredAt);
  const panic = status.data ?? trigger.data;
  const allowed = hasPermission(me, 'emergency:panic');

  const call112 = () => void Linking.openURL(`tel:${EMERGENCY_NUMBER}`).catch(() => undefined);

  if (!allowed) {
    return (
      <View style={styles.body}>
        <T variant="heading">{t('panic.notAllowed')}</T>
        <Button label={t('panic.call112')} variant="danger" onPress={call112} />
      </View>
    );
  }

  if (panic) {
    return (
      <ScrollView contentContainerStyle={styles.body} testID="panic-active">
        <T variant="title" accessibilityLiveRegion="assertive">{t(`panic.status.${panic.status}`)}</T>
        <T>{t('panic.elapsed', { time: mmss(elapsed) })}</T>
        <T muted>{t('panic.clipsRequested', { count: panic.clips_requested })}</T>
        <Card>
          <T variant="heading">{t('panic.whoCalled')}</T>
          {panic.callees.length === 0 ? <T muted>{t('panic.noCallees')}</T> : null}
          {panic.callees.map((c: PanicCallee, i: number) => (
            <Row key={`${c.name}-${i}`} style={styles.callee}>
              <View style={styles.flex}>
                <T>{c.name}</T>
                <T variant="caption" muted>
                  {t(`panic.channel.${c.channel}`)}
                  {c.phone_last4 ? ` · ••${c.phone_last4}` : ''}
                </T>
              </View>
              <T style={{ fontWeight: '700', color: c.status === 'failed' || c.status === 'no_answer' ? colors.danger : colors.text }}>
                {t(`panic.calleeStatus.${c.status}`)}
              </T>
            </Row>
          ))}
        </Card>
        {!TERMINAL.includes(panic.status) ? (
          <Button label={t('panic.cancel')} hint={t('panic.cancelHint')} variant="secondary" busy={cancel.isPending} onPress={() => cancel.mutate()} />
        ) : null}
        <Button label={t('panic.call112')} variant="danger" onPress={call112} />
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.body} testID="panic-idle">
      <T variant="title">{t('panic.title')}</T>
      <T muted>{t('panic.explain')}</T>
      {sites.length > 1 ? (
        <View style={styles.sites} accessibilityRole="radiogroup" accessibilityLabel={t('panic.chooseSite')}>
          {sites.map((s) => (
            <Button
              key={s.site_id}
              label={s.name}
              variant={siteId === s.site_id ? 'primary' : 'secondary'}
              onPress={() => setSiteId(s.site_id)}
            />
          ))}
        </View>
      ) : null}
      {!online ? (
        <T accessibilityRole="alert" style={{ color: colors.danger }}>
          {t('panic.offline')}
        </T>
      ) : null}
      <View style={styles.hold}>
        <HoldToConfirmButton
          testID="panic-hold"
          label={t('panic.hold')}
          holdingLabel={(s) => t('panic.holding', { seconds: s })}
          hint={t('panic.holdHint')}
          a11yArmedAnnouncement={t('panic.a11yArmed')}
          holdMs={holdMs}
          disabled={!siteId || trigger.isPending}
          onConfirm={() => siteId && trigger.mutate(siteId)}
        />
      </View>
      {trigger.isPending ? <T accessibilityLiveRegion="assertive">{t('panic.sending')}</T> : null}
      {trigger.isError ? (
        <Card>
          <T accessibilityRole="alert" style={{ color: colors.danger, fontWeight: '700' }}>
            {t('panic.failed')}
          </T>
          <Button label={t('common.retry')} onPress={() => siteId && trigger.mutate(siteId)} />
        </Card>
      ) : null}
      <Button label={t('panic.call112')} variant={trigger.isError || !online ? 'danger' : 'ghost'} onPress={call112} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  hold: { paddingVertical: spacing.xl },
  sites: { gap: spacing.sm },
  callee: { justifyContent: 'space-between', paddingVertical: spacing.xs },
  flex: { flex: 1 },
});

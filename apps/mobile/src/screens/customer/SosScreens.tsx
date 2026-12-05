/**
 * SOS / panic (hold 3 s, or two-step with a screen reader) and robbery mode (BL-10: silent —
 * no sound, no visible alarm, screen looks idle while the call chain and live link run).
 * POST /emergency with an Idempotency-Key and retries; if delivery fails the user is offered
 * a direct 112 call immediately — the app never leaves the user without a path to help.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { getApi, type Panic, type PanicCallee } from '@/api';
import { useAuth } from '@/auth/AuthProvider';
import { hasPermission } from '@/auth/roles';
import { HoldToConfirmButton } from '@/components/HoldToConfirmButton';
import { useActiveSite, useEmergencyConfig } from '@/data/queries';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Chip, ChipRow, Group, ListRow } from '@/ds/controls';
import { Icon, I } from '@/ds/icons';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { newId } from '@/lib/id';
import { clock } from '@/lib/time';
import { useIsOnline } from '@/offline/network';
import { reportError } from '@/telemetry/errorReporter';
import { Screen } from '@/wm/Screen';

export const EMERGENCY_NUMBER = '112';
const TERMINAL: Panic['status'][] = ['cancelled', 'expired'];
const call112 = () => void Linking.openURL(`tel:${EMERGENCY_NUMBER}`).catch(() => undefined);

function useElapsed(since: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [since]);
  return since ? Math.max(0, Math.floor((now - Date.parse(since)) / 1000)) : 0;
}

/** Panic trigger + status polling + cancel, shared by SOS and robbery mode. */
export function usePanic(reason?: string) {
  const qc = useQueryClient();
  const [panicId, setPanicId] = useState<string | null>(null);
  const idem = useRef<string | null>(null);
  const trigger = useMutation({
    mutationFn: (siteId: string) => {
      idem.current ??= newId();
      return getApi().triggerPanic(siteId, idem.current, reason);
    },
    // Emergency must go out even if React Query thinks we're offline; the client retries.
    networkMode: 'always',
    onSuccess: (p) => setPanicId(p.panic_id),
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
  // A poll that omits callees (older gateways) must not blank the list the trigger response already gave us.
  const polled = status.data;
  const first = trigger.data;
  const panic = polled ? { ...polled, callees: polled.callees.length ? polled.callees : (first?.callees ?? []), clips_requested: polled.clips_requested || (first?.clips_requested ?? 0) } : first;
  return { trigger, panic, cancel };
}

export function SosScreen({ holdMs = 3000 }: { holdMs?: number }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { me } = useAuth();
  const online = useIsOnline();
  const { site, sites } = useActiveSite();
  const [chosen, setChosen] = useState<string | null>(null);
  const siteId = chosen ?? site?.site_id ?? null;
  const { trigger, panic, cancel } = usePanic();
  const cfg = useEmergencyConfig();
  const elapsed = useElapsed(panic?.created_at ?? null);
  const allowed = hasPermission(me, 'emergency:trigger');

  if (!allowed) {
    return (
      <Screen large title={t('panic.title')} testID="sos">
        <Banner inline tone="warning" icon={I.Lock} title={t('panic.notAllowed')} />
        <Button label={t('panic.call112')} icon={I.Phone} variant="destructive" size="lg" full onPress={call112} />
      </Screen>
    );
  }

  if (panic) {
    const live = !TERMINAL.includes(panic.status);
    return (
      <Screen large title={t(`panic.status.${panic.status}`)} testID="panic-active" banners={false}>
        <View style={{ padding: 16, borderRadius: 14, backgroundColor: live ? c.destructive : c.surface2, gap: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Icon as={live ? I.Radio : I.CircleCheck} size={20} color={live ? c.destructiveForeground : c.muted} />
            <Text variant="h2" color={live ? c.destructiveForeground : undefined} accessibilityLiveRegion="assertive">{t(`panic.status.${panic.status}`)}</Text>
          </View>
          <Text variant="numLg" color={live ? c.destructiveForeground : undefined}>{clock(elapsed)}</Text>
          <Text variant="label" color={live ? c.destructiveForeground : c.muted}>{t('panic.clipsRequested', { count: panic.clips_requested })}</Text>
        </View>
        <Card title={t('panic.whoCalled')}>
          {panic.callees.length === 0 ? <Text tone="muted">{t('panic.noCallees')}</Text> : null}
          <View style={{ gap: 10 }}>
            {panic.callees.map((p: PanicCallee, i: number) => (
              <View key={`${p.name}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Icon as={p.channel === 'voice' ? I.PhoneCall : p.channel === 'whatsapp' ? I.MessageSquare : I.Bell} size={16} color={c.muted} />
                <View style={{ flex: 1 }}>
                  <Text variant="label" weight="600">{p.name}</Text>
                  <Text variant="caption" tone="muted">
                    {t(`panic.channel.${p.channel}`)}
                    {p.phone_last4 ? ` · ••${p.phone_last4}` : ''}
                  </Text>
                </View>
                <Text variant="label" weight="700" tone={p.status === 'failed' || p.status === 'no_answer' ? 'danger' : p.status === 'answered' || p.status === 'delivered' ? 'success' : 'default'}>
                  {t(`panic.calleeStatus.${p.status}`)}
                </Text>
              </View>
            ))}
          </View>
        </Card>
        {live ? <Button label={t('panic.cancel')} variant="secondary" size="lg" full loading={cancel.isPending} onPress={() => cancel.mutate()} accessibilityLabel={`${t('panic.cancel')}. ${t('panic.cancelHint')}`} testID="panic-cancel" /> : null}
        <Button label={t('panic.call112')} icon={I.Phone} variant="destructive" size="lg" full onPress={call112} />
      </Screen>
    );
  }

  return (
    <Screen large title={t('panic.title')} testID="sos">
      <Text variant="body" tone="muted">{t('panic.explain')}</Text>
      {sites.length > 1 ? (
        <ChipRow>
          {sites.map((s) => (
            <Chip key={s.site_id} label={s.name} selected={siteId === s.site_id} onPress={() => setChosen(s.site_id)} icon={I.MapPin} />
          ))}
        </ChipRow>
      ) : null}
      {!online ? <Banner inline tone="danger" icon={I.WifiOff} title={t('panic.offline')} /> : null}
      <View style={{ paddingVertical: 20 }}>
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
      {trigger.isPending ? <Text variant="label" center accessibilityLiveRegion="assertive">{t('panic.sending')}</Text> : null}
      {trigger.isError ? (
        <Banner inline tone="solidDanger" icon={I.CircleAlert} title={t('panic.failed')} actionLabel={t('common.retry')} onAction={() => siteId && trigger.mutate(siteId)} testID="panic-failed" />
      ) : null}
      <Button label={t('panic.call112')} icon={I.Phone} variant={trigger.isError || !online ? 'destructive' : 'dangerOutline'} size="lg" full onPress={call112} testID="call-112" />
      <Group title={t('panic.more')}>
        <ListRow title={t('robbery.title')} subtitle={t('robbery.subtitle')} icon={I.EyeOff} onPress={() => router.push('/robbery')} testID="open-robbery" />
        <ListRow title={t('emergency.title')} subtitle={t('emergency.subtitle')} icon={I.ShieldAlert} onPress={() => router.push('/emergency')} />
      </Group>
      {cfg.data ? (
        <Text variant="caption" tone="faint">
          {cfg.data.police_contact.verified ? t('panic.policeVerified', { station: cfg.data.police_contact.station ?? '' }) : t('panic.policeNotVerified')}
        </Text>
      ) : null}
    </Screen>
  );
}

/**
 * Robbery mode (BL-10). Designed to be used in front of an intruder: dark, quiet, no haptics
 * after confirm, nothing that looks like an alarm. Exit needs a long-press so it can't be
 * dismissed by someone grabbing the phone.
 */
export function RobberyScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { site } = useActiveSite();
  const { trigger, panic } = usePanic('Robbery mode (silent) from WatchMAN mobile app');
  const elapsed = useElapsed(panic?.created_at ?? null);
  const started = !!panic;
  return (
    <View style={{ flex: 1, backgroundColor: '#050708', paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24, paddingHorizontal: 24 }} testID="robbery">
      {!started ? (
        <View style={{ flex: 1, gap: 18 }}>
          <Text variant="title" color="#e9eef0">{t('robbery.title')}</Text>
          <Text variant="body" color="#a3b0b8">{t('robbery.explain')}</Text>
          {[t('robbery.p1'), t('robbery.p2'), t('robbery.p3')].map((p) => (
            <View key={p} style={{ flexDirection: 'row', gap: 10 }}>
              <Icon as={I.Check} size={16} color="#7c8a93" />
              <Text variant="body" color="#c3cfd4" style={{ flex: 1 }}>{p}</Text>
            </View>
          ))}
          <View style={{ flex: 1 }} />
          <HoldToConfirmButton
            testID="robbery-hold"
            label={t('robbery.hold')}
            holdingLabel={(s) => t('panic.holding', { seconds: s })}
            hint={t('panic.holdHint')}
            a11yArmedAnnouncement={t('panic.a11yArmed')}
            size={180}
            disabled={!site || trigger.isPending}
            onConfirm={() => site && trigger.mutate(site.site_id)}
          />
          {trigger.isError ? <Text variant="label" color="#ff6b7d" center>{t('panic.failed')}</Text> : null}
          <Button label={t('common.cancel')} variant="ghost" onPress={() => router.back()} />
        </View>
      ) : (
        <Pressable onLongPress={() => router.back()} delayLongPress={1500} style={{ flex: 1, justifyContent: 'flex-end', gap: 6 }} accessibilityLabel={t('robbery.activeA11y')} accessibilityHint={t('robbery.exitHint')} testID="robbery-active">
          {/* Deliberately low-contrast and tiny: only the owner knows to look. */}
          <Text variant="caption" color="#2a3439">{t('robbery.active', { time: clock(elapsed) })}</Text>
          <Text variant="caption" color="#2a3439">{t('robbery.exit')}</Text>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.primary + '55' }} />
        </Pressable>
      )}
    </View>
  );
}

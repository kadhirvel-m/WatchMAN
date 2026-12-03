/**
 * Home / ops summary: arm state, what needs a human right now, key numbers, live peek,
 * site health and today's digest — one glance answers "is my shop OK?".
 */
import { router } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { useAlertAction } from '@/data/actions';
import { useActiveSite, useAlerts, useArmState, useCameras, useDashboard, useInbox, useSiteHealth, useSummary } from '@/data/queries';
import { Badge } from '@/ds/Badge';
import { Button, IconButton } from '@/ds/Button';
import { Card, SectionHeader } from '@/ds/Card';
import { Meter } from '@/ds/charts';
import { Icon, I, SEVERITY_ORDER, type LucideIcon } from '@/ds/icons';
import { Stat } from '@/ds/Stat';
import { CardSkeleton, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { radius } from '@/ds/tokens';
import { timeIst } from '@/lib/time';
import { AlertRow } from '@/wm/alerts';
import { useLoc } from '@/wm/format';
import { useCan } from '@/wm/hooks';
import { LivePlayer } from '@/wm/media';
import { SiteSwitcher } from '@/wm/QueryView';
import { Screen } from '@/wm/Screen';

function greetingKey(): string {
  const h = (new Date().getUTCHours() + 5.5) % 24;
  return h < 12 ? 'home.morning' : h < 17 ? 'home.afternoon' : 'home.evening';
}

export function HomeScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const { me } = useAuth();
  const { site } = useActiveSite();
  const dash = useDashboard();
  const open = useAlerts({ status: 'open' });
  const cams = useCameras(site?.site_id);
  const arm = useArmState(site?.site_id);
  const health = useSiteHealth(site?.site_id ?? '');
  const summary = useSummary(site?.site_id);
  const inbox = useInbox();
  const act = useAlertAction();
  const canAck = useCan('alerts:ack');
  const unread = inbox.data?.items.filter((i) => !i.read_at).length ?? 0;
  const firstName = (me?.display_name ?? '').split(' ')[0] ?? '';

  const refreshing = dash.isRefetching || open.isRefetching;
  const refresh = () => void Promise.all([dash.refetch(), open.refetch(), cams.refetch(), arm.refetch(), health.refetch(), summary.refetch()]);

  const openItems = open.data?.items ?? [];
  const d = dash.data;
  const camsOnline = d?.cameras.by_status.online ?? 0;
  const camsTotal = d?.cameras.total ?? 0;

  return (
    <Screen
      large
      title={t(greetingKey(), { name: firstName }).replace(/,\s*$/, '')}
      eyebrow={me?.tenants[0]?.name ?? ''}
      testID="home"
      onRefresh={refresh}
      refreshing={refreshing}
      right={
        <>
          <IconButton icon={I.Search} label={t('search.title')} onPress={() => router.push('/search')} testID="home-search" />
          <IconButton icon={I.Bell} label={t('inbox.title')} badge={unread} onPress={() => router.push('/inbox')} testID="home-inbox" />
        </>
      }
    >
      <SiteSwitcher />

      {/* Status hero */}
      {arm.data || arm.isPending ? (
        arm.data ? (
          <ArmHero state={arm.data.state} by={arm.data.changed_by_name} at={arm.data.changed_at} next={arm.data.next_change_at} openCount={openItems.length} critical={openItems.filter((a) => a.severity === 'critical').length} />
        ) : (
          <CardSkeleton h={132} />
        )
      ) : null}

      {/* Needs attention */}
      <View style={{ gap: 10 }}>
        <SectionHeader title={t('home.needsYou')} action={openItems.length ? t('common.viewAll') : undefined} onAction={() => router.push('/alerts')} />
        {open.data === undefined ? (
          open.error ? <ErrorState error={open.error} onRetry={() => void open.refetch()} /> : <CardSkeleton h={88} />
        ) : openItems.length === 0 ? (
          <Card testID="home-all-clear">
            <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
              <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: c.successBg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon as={I.ShieldCheck} size={20} color={c.success} />
              </View>
              <View style={{ flex: 1 }}>
                <Text variant="h3">{t('home.allClear')}</Text>
                <Text variant="caption" tone="muted">{t('home.allClearBody')}</Text>
              </View>
            </View>
          </Card>
        ) : (
          openItems.slice(0, 3).map((a) => (
            <AlertRow key={a.alert_id} alert={a} canAct={canAck} onPress={() => router.push(`/alerts/${a.alert_id}`)} onAction={(x) => void act(a, x)} testID={`home-alert-${a.alert_id}`} />
          ))
        )}
      </View>

      {/* KPIs */}
      {d ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          <Stat
            label={t('home.openAlerts')}
            value={String(d.alerts.open_total)}
            icon={I.Bell}
            tone={d.alerts.open_total ? c.sev.high : undefined}
            foot={t('home.last24', { count: d.alerts.last_24h })}
            onPress={() => router.push('/alerts')}
            testID="kpi-open"
          />
          <Stat
            label={t('home.camerasOnline')}
            value={`${camsOnline}`}
            suffix={` / ${camsTotal}`}
            icon={I.Video}
            tone={camsOnline < camsTotal ? c.warning : c.success}
            foot={camsOnline < camsTotal ? t('home.camerasNeedHelp', { count: camsTotal - camsOnline }) : t('home.camerasAllGood')}
            onPress={() => router.push('/sites')}
            testID="kpi-cameras"
          />
        </View>
      ) : dash.error ? null : (
        <CardSkeleton h={96} />
      )}
      {d && d.alerts.open_total > 0 ? (
        <View style={{ gap: 6 }}>
          <Meter parts={SEVERITY_ORDER.map((s) => ({ value: d.alerts.open_by_severity[s] ?? 0, color: c.chart[s] }))} height={8} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {SEVERITY_ORDER.filter((s) => d.alerts.open_by_severity[s]).map((s) => (
              <Text key={s} variant="caption" tone="muted">
                <Text variant="caption" weight="700" color={c.sev[s]}>{d.alerts.open_by_severity[s]}</Text> {t(`severity.${s}`)}
              </Text>
            ))}
          </View>
        </View>
      ) : null}

      {/* Live peek */}
      {cams.data && cams.data.items.length ? (
        <View style={{ gap: 10 }}>
          <SectionHeader title={t('home.livePeek')} action={t('home.openLive')} onAction={() => router.push('/live')} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {cams.data.items.filter((x) => x.status === 'online').slice(0, 2).map((cam) => (
              <View key={cam.camera_id} style={{ flex: 1 }}>
                <LivePlayer camera={cam} tile onPress={() => router.push(`/camera/${cam.camera_id}`)} />
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* Quick actions */}
      <View style={{ gap: 10 }}>
        <SectionHeader title={t('home.quick')} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Quick icon={I.ListChecks} label={t('checklist.title')} onPress={() => router.push('/checklist')} />
          <Quick icon={I.History} label={t('playback.title')} onPress={() => router.push('/playback')} />
          <Quick icon={I.Film} label={t('clips.title')} onPress={() => router.push('/clips')} />
          <Quick icon={I.BellOff} label={t('snoozes.title')} onPress={() => router.push('/snoozes')} />
          <Quick icon={I.Bot} label={t('assistant.title')} onPress={() => router.push('/assistant')} />
          <Quick icon={I.Activity} label={t('reports.title')} onPress={() => router.push('/reports')} />
        </View>
      </View>

      {/* Health */}
      {health.data && health.data.issues.length ? (
        <Card title={t('home.health')} subtitle={site?.name} icon={<Icon as={I.Activity} size={18} color={c.warning} />} onPress={() => router.push(`/site/${site?.site_id}`)} testID="home-health">
          <View style={{ gap: 8 }}>
            {health.data.issues.slice(0, 3).map((iss, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                <Icon as={I.TriangleAlert} size={14} color={c.warning} />
                <Text variant="label" style={{ flex: 1 }}>{loc(iss.message)}</Text>
                <Text variant="caption" tone="faint">{timeIst(iss.since)}</Text>
              </View>
            ))}
          </View>
        </Card>
      ) : null}

      {/* Digest */}
      {summary.data ? (
        <Card title={t('home.digest')} subtitle={t('reports.forDate', { date: summary.data.date })} icon={<Icon as={I.Sparkles} size={18} color={c.gold} />} onPress={() => router.push('/reports')} testID="home-digest">
          <Text variant="body" tone="muted" numberOfLines={4}>{loc(summary.data.text)}</Text>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <Badge label={t('reports.alertsCount', { count: summary.data.stats.alerts_total })} />
            <Badge label={t('summary.falseAlarms', { count: summary.data.stats.false_alarms })} />
            {summary.data.stats.camera_uptime_pct !== null && summary.data.stats.camera_uptime_pct !== undefined ? <Badge label={t('reports.uptime', { pct: summary.data.stats.camera_uptime_pct })} tone="success" /> : null}
          </View>
        </Card>
      ) : null}
    </Screen>
  );
}

function ArmHero({ state, by, at, next, openCount, critical }: { state: 'armed' | 'disarmed' | 'armed_schedule'; by?: string | null; at: string; next?: string | null; openCount: number; critical: number }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const armed = state !== 'disarmed';
  const tone = critical ? c.destructive : armed ? c.primary : c.warning;
  return (
    <View
      testID="arm-hero"
      style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: tone + '66', backgroundColor: critical ? c.destructiveMuted : armed ? c.accent : c.warningBg, padding: 16, gap: 12 }}
    >
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: tone + '26', borderWidth: 1, borderColor: tone + '55', alignItems: 'center', justifyContent: 'center' }}>
          <Icon as={critical ? I.ShieldAlert : armed ? I.ShieldCheck : I.ShieldOff} size={26} color={tone} />
        </View>
        <View style={{ flex: 1 }}>
          <Text variant="eyebrow" color={tone}>{t(`arm.state.${state}`)}</Text>
          <Text variant="h2">{critical ? t('home.heroCritical', { count: critical }) : openCount ? t('home.heroOpen', { count: openCount }) : t('home.heroQuiet')}</Text>
          <Text variant="caption" tone="muted" numberOfLines={2}>
            {next ? t(armed ? 'arm.disarmsAt' : 'arm.armsAt', { time: timeIst(next) }) : t('arm.changedBy', { name: by ?? '—', time: timeIst(at) })}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Button label={armed ? t('arm.disarm') : t('arm.arm')} icon={armed ? I.LockOpen : I.Lock} variant={armed ? 'secondary' : 'primary'} full onPress={() => router.push('/arm')} testID="hero-arm" />
        </View>
        {openCount ? (
          <View style={{ flex: 1 }}>
            <Button label={t('home.review')} icon={I.Bell} variant={critical ? 'destructive' : 'primary'} full onPress={() => router.push('/alerts')} />
          </View>
        ) : (
          <View style={{ flex: 1 }}>
            <Button label={t('checklist.title')} icon={I.ListChecks} variant="secondary" full onPress={() => router.push('/checklist')} />
          </View>
        )}
      </View>
    </View>
  );
}

function Quick({ icon, label, onPress }: { icon: LucideIcon; label: string; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <View style={{ width: '31.5%', flexGrow: 1 }}>
      <Card onPress={onPress} padded={false} accessibilityLabel={label} style={{ paddingVertical: 12, paddingHorizontal: 8, alignItems: 'center', gap: 6, minHeight: 76, justifyContent: 'center' }}>
        <Icon as={icon} size={20} color={c.primary} />
        <Text variant="caption" weight="600" center numberOfLines={2}>{label}</Text>
      </Card>
    </View>
  );
}

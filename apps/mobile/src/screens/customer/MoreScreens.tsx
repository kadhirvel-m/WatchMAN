/**
 * More tab and account/settings screens: emergency controls, reports/digest, notifications
 * inbox, notification settings (quiet hours N04, recipients), profile, language, appearance,
 * sessions/devices, help, about.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { Linking, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi, type NotificationPrefs, type Severity, type ToggleAction } from '@/api';
import { useAuth } from '@/auth/AuthProvider';
import { hasPermission, type Permission } from '@/auth/roles';
import { getConfig } from '@/config/env';
import { useQueuedAction } from '@/data/actions';
import { api, qk, useActiveSite, useDrills, useEmergencyConfig, useInbox, usePlatformStatus, usePolicies, usePrefs, useSessions, useSummary, useTimeseries } from '@/data/queries';
import { useScenario, SCENARIO_KEYS } from '@/demo/scenario';
import { Badge } from '@/ds/Badge';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Donut, StackedBars } from '@/ds/charts';
import { Avatar, Group, ListRow, Segmented, SwitchRow, TextField } from '@/ds/controls';
import { Icon, I, SEVERITY_ICON, SEVERITY_ORDER } from '@/ds/icons';
import { BottomSheet } from '@/ds/Sheet';
import { CardSkeleton, EmptyState, ErrorState } from '@/ds/states';
import { Stat } from '@/ds/Stat';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { useToast } from '@/ds/Toast';
import { dayIst, formatIst, formatRelative, timeIst } from '@/lib/time';
import { useSettings } from '@/settings/store';
import { BrandLockup } from '@/wm/Brand';
import { duration, ruleLabel, useLoc } from '@/wm/format';
import { useCan } from '@/wm/hooks';
import { QueryView, SiteSwitcher } from '@/wm/QueryView';
import { Screen } from '@/wm/Screen';

/* ------------------------------------------------------------------ More */

export function MoreScreen() {
  const { t, i18n } = useTranslation();
  const { c } = useTheme();
  const { me, signOut, selection, switchMode } = useAuth();
  const inbox = useInbox();
  const unread = inbox.data?.items.filter((x) => !x.read_at).length ?? 0;
  const theme = useSettings((s) => s.theme);
  const canTech = me?.roles.includes('technician');
  const canFace = hasPermission(me, 'face_template:write');
  return (
    <Screen large title={t('tabs.more')} testID="more">
      <Card onPress={() => router.push('/profile')} testID="profile-card">
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <Avatar name={me?.display_name ?? '?'} size={48} tone="gold" />
          <View style={{ flex: 1 }}>
            <Text variant="h3">{me?.display_name}</Text>
            <Text variant="caption" tone="muted">{[t(`roles.${me?.roles[0] ?? 'viewer'}`), me?.tenants[0]?.name].filter(Boolean).join(' · ')}</Text>
          </View>
          <Icon as={I.ChevronRight} size={18} color={c.faint} />
        </View>
      </Card>
      <Group title={t('more.security')}>
        <ListRow title={t('arm.title')} icon={I.Lock} onPress={() => router.push('/arm')} />
        <ListRow title={t('checklist.title')} icon={I.ListChecks} onPress={() => router.push('/checklist')} />
        <ListRow title={t('emergency.title')} icon={I.ShieldAlert} iconColor={c.destructive} onPress={() => router.push('/emergency')} />
        {canFace ? <ListRow title={t('face.title')} icon={I.ScanSearch} onPress={() => router.push('/face')} testID="more-face" /> : null}
        <ListRow title={t('incidents.title')} icon={I.MessageSquare} onPress={() => router.push('/incidents')} />
        <ListRow title={t('snoozes.title')} icon={I.BellOff} onPress={() => router.push('/snoozes')} />
      </Group>
      <Group title={t('more.video')}>
        <ListRow title={t('playback.title')} icon={I.History} onPress={() => router.push('/playback')} />
        <ListRow title={t('search.title')} icon={I.Search} onPress={() => router.push('/search')} />
        <ListRow title={t('clips.title')} icon={I.Film} onPress={() => router.push('/clips')} />
        <ListRow title={t('share.title')} icon={I.Share2} onPress={() => router.push('/share-live')} />
      </Group>
      <Group title={t('more.sites')}>
        <ListRow title={t('sites.title')} icon={I.Store} onPress={() => router.push('/sites')} />
        <ListRow title={t('escrow.title')} icon={I.CloudUpload} onPress={() => router.push('/escrow')} />
        <ListRow title={t('quality.title')} icon={I.ScanLine} onPress={() => router.push('/quality')} />
        <ListRow title={t('reports.title')} icon={I.Activity} onPress={() => router.push('/reports')} />
      </Group>
      <Group title={t('more.app')}>
        <ListRow title={t('assistant.title')} icon={I.Bot} onPress={() => router.push('/assistant')} />
        <ListRow title={t('inbox.title')} icon={I.Bell} value={unread ? String(unread) : undefined} onPress={() => router.push('/inbox')} />
        <ListRow title={t('notifications.title')} icon={I.BellRing} onPress={() => router.push('/settings/notifications')} />
        <ListRow title={t('settings.language')} icon={I.Languages} value={i18n.language === 'ta' ? 'தமிழ்' : 'English'} onPress={() => router.push('/settings/language')} />
        <ListRow title={t('settings.appearance')} icon={theme === 'light' ? I.Sun : I.Moon} value={t(`settings.themes.${theme}`)} onPress={() => router.push('/settings/appearance')} />
        <ListRow title={t('sessions.title')} icon={I.Smartphone} onPress={() => router.push('/settings/sessions')} />
        <ListRow title={t('help.title')} icon={I.CircleHelp} onPress={() => router.push('/help')} />
        <ListRow title={t('about.title')} icon={I.Info} onPress={() => router.push('/about')} />
      </Group>
      {canTech && selection?.kind === 'mode' ? (
        <Group>
          <ListRow title={t('mode.switchToTech')} icon={I.Wrench} onPress={() => switchMode('technician')} />
        </Group>
      ) : null}
      {getConfig().mock ? <DemoPanel /> : null}
      <Button label={t('auth.signOut')} icon={I.LogOut} variant="dangerOutline" full onPress={() => void signOut()} testID="sign-out" />
    </Screen>
  );
}

/** Mock mode: lets reviewers flip the hard states live. */
function DemoPanel() {
  const { t } = useTranslation();
  const sc = useScenario();
  const { reloadMe } = useAuth();
  const qc = useQueryClient();
  return (
    <Group title={t('demo.title')} footer={t('demo.footer')}>
      {SCENARIO_KEYS.map((k) => (
        <SwitchRow
          key={k}
          title={t(`demo.${k}`)}
          value={sc[k]}
          onValueChange={(v) => {
            sc.set(k, v);
            void reloadMe().then(() => qc.invalidateQueries());
          }}
          testID={`demo-${k}`}
        />
      ))}
    </Group>
  );
}

/* ------------------------------------------------------------------ Emergency controls */

const DURATIONS = [1, 4, 12] as const;
export function EmergencyScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { me } = useAuth();
  const qc = useQueryClient();
  const { site } = useActiveSite();
  const siteId = site?.site_id ?? null;
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState<(typeof DURATIONS)[number]>(1);
  const cfg = useEmergencyConfig();
  const drills = useDrills();
  const state = useQuery({ queryKey: ['emergencyState', siteId], queryFn: () => getApi().emergencyState(siteId!), enabled: !!siteId });
  type Op = { kind: 'start' | 'end'; action: ToggleAction };
  const act = useMutation({
    mutationFn: async (op: Op) => {
      if (op.kind === 'start') await getApi().startEmergency({ action: op.action, scope: 'site', site_id: siteId!, reason: reason.trim(), duration_minutes: hours * 60 });
      else {
        const id = state.data?.ids[op.action];
        if (id) await getApi().endEmergency(id, reason.trim() || 'ended from app');
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['emergencyState', siteId] });
      void qc.invalidateQueries({ queryKey: qk.emergencies });
    },
  });
  const drill = useMutation({ mutationFn: () => api().startDrill(siteId!), onSuccess: () => void qc.invalidateQueries({ queryKey: qk.drills }) });
  const can = (p: Permission) => hasPermission(me, p);
  const anyAllowed = can('emergency:trigger');
  const reasonOk = reason.trim().length >= 3;
  const s = state.data;
  const controls: { perm: Permission; on: boolean; action: ToggleAction; key: string }[] = s
    ? [
        { perm: 'emergency:trigger', on: s.muted, action: 'mute', key: 'mute' },
        { perm: 'emergency:trigger', on: s.analysis_paused, action: 'pause_analysis', key: 'pause' },
        { perm: 'emergency:trigger', on: s.lockdown, action: 'lockdown', key: 'lockdown' },
      ]
    : [];
  return (
    <Screen title={t('emergency.title')} back testID="emergency">
      <SiteSwitcher />
      {!anyAllowed ? (
        <EmptyState icon={I.Lock} title={t('emergency.notAllowed')} body={t('emergency.notAllowedBody')} />
      ) : s === undefined ? (
        state.error ? <ErrorState error={state.error} onRetry={() => void state.refetch()} /> : <CardSkeleton h={160} />
      ) : (
        <>
          <Text variant="body" tone="muted">{t('emergency.explain')}</Text>
          {s.until ? <Banner inline tone="danger" icon={I.Timer} title={t('emergency.until', { at: formatIst(s.until) })} /> : null}
          <TextField label={t('emergency.reason')} value={reason} onChangeText={setReason} placeholder={t('emergency.reasonPlaceholder')} maxLength={200} error={reason && !reasonOk ? t('emergency.reasonRequired') : null} />
          <Text variant="label" tone="muted">{t('emergency.duration')}</Text>
          <Segmented value={String(hours)} onChange={(v) => setHours(Number(v) as (typeof DURATIONS)[number])} options={DURATIONS.map((h) => ({ value: String(h), label: t('emergency.hours', { count: h }) }))} />
          {controls.map((ctl) => (
            <Card key={ctl.key} tone={ctl.on ? 'danger' : 'default'} title={t(`emergency.${ctl.key}.title`)} right={<Badge label={ctl.on ? t('emergency.on') : t('emergency.off')} tone={ctl.on ? 'solidDanger' : 'neutral'} />} testID={`emergency-${ctl.key}`}>
              <Text variant="body" tone="muted">{t(`emergency.${ctl.key}.body`)}</Text>
              <View style={{ marginTop: 12 }}>
                {can(ctl.perm) ? (
                  <Button
                    label={ctl.on ? t(`emergency.${ctl.key}.disable`) : t(`emergency.${ctl.key}.enable`)}
                    variant={ctl.on ? 'secondary' : 'destructive'}
                    full
                    disabled={!ctl.on && !reasonOk}
                    loading={act.isPending && act.variables?.action === ctl.action}
                    onPress={() => act.mutate({ kind: ctl.on ? 'end' : 'start', action: ctl.action })}
                  />
                ) : (
                  <Text variant="caption" tone="muted">{t('emergency.noPermission')}</Text>
                )}
              </View>
            </Card>
          ))}
          {act.isError ? <Banner inline tone="danger" icon={I.CircleAlert} title={t('emergency.failed')} /> : null}
        </>
      )}
      {cfg.data ? (
        <Group title={t('emergency.setup')}>
          <ListRow title={t('emergency.police')} subtitle={[cfg.data.police_contact.station, cfg.data.police_contact.phone].filter(Boolean).join(' · ')} icon={I.Shield} value={cfg.data.police_contact.verified ? t('emergency.verified') : t('emergency.unverified')} />
          <ListRow title={t('emergency.silent')} value={cfg.data.silent_mode ? t('common.on') : t('common.off')} icon={I.EyeOff} />
          <ListRow title={t('emergency.liveLink')} value={t('share.minutes', { count: cfg.data.live_link_minutes })} icon={I.Link2} />
          {cfg.data.panic_inputs.map((p) => (
            <ListRow key={p.id} title={p.label} subtitle={p.last_tested_at ? t('emergency.tested', { when: formatRelative(p.last_tested_at, t) }) : t('emergency.neverTested')} icon={p.kind === 'wireless_button' ? I.Radio : I.Router} />
          ))}
        </Group>
      ) : null}
      {drills.data ? (
        <Card title={t('emergency.drills')} subtitle={t('emergency.drillsSub')} icon={<Icon as={I.TimerReset} size={18} color={c.primary} />}>
          <View style={{ gap: 6 }}>
            {drills.data.items.slice(0, 3).map((d) => (
              <View key={d.id} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text variant="label">{formatIst(d.completed_at ?? d.scheduled_at)}</Text>
                <Badge label={t(`emergency.drill.${d.status}`)} tone={d.status === 'passed' ? 'success' : d.status === 'failed' ? 'danger' : 'info'} />
              </View>
            ))}
          </View>
          {can('emergency:trigger') ? <Button label={t('emergency.runDrill')} variant="secondary" full icon={I.Play} loading={drill.isPending} onPress={() => drill.mutate()} /> : null}
        </Card>
      ) : null}
    </Screen>
  );
}

/* ------------------------------------------------------------------ Reports / digest */

export function ReportsScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const { site } = useActiveSite();
  const [range, setRange] = useState<'24h' | '7d' | '30d'>('7d');
  const ts = useTimeseries(range, site?.site_id);
  const summary = useSummary(site?.site_id);
  return (
    <Screen title={t('reports.title')} back testID="reports" onRefresh={() => void Promise.all([ts.refetch(), summary.refetch()])} refreshing={ts.isRefetching}>
      <SiteSwitcher />
      {summary.data ? (
        <Card title={t('reports.digest')} subtitle={t('reports.forDate', { date: dayIst(`${summary.data.date}T12:00:00+05:30`) })} icon={<Icon as={I.Sparkles} size={18} color={c.gold} />} testID="digest">
          <Text variant="body">{loc(summary.data.text)}</Text>
          {summary.data.highlights.length ? (
            <View style={{ gap: 6, marginTop: 12 }}>
              {summary.data.highlights.map((h) => (
                <ListRow key={h.alert_id} title={loc(h.title, t('alerts.detailTitle'))} subtitle={timeIst(h.at)} icon={h.severity ? SEVERITY_ICON[h.severity] : I.Bell} iconColor={h.severity ? c.sev[h.severity] : undefined} onPress={() => router.push(`/alerts/${h.alert_id}`)} />
              ))}
            </View>
          ) : null}
        </Card>
      ) : summary.error ? <ErrorState error={summary.error} onRetry={() => void summary.refetch()} /> : <CardSkeleton h={140} />}
      <Segmented value={range} onChange={setRange} options={(['24h', '7d', '30d'] as const).map((r) => ({ value: r, label: t(`reports.range.${r}`) }))} />
      <QueryView q={ts} skeleton={<CardSkeleton h={200} />}>
        {(d) => (
          <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <Stat label={t('reports.total')} value={String(d.totals.total)} icon={I.Bell} />
              <Stat label={t('reports.falseRate')} value={d.totals.total ? `${Math.round((d.totals.false_alarms / d.totals.total) * 100)}%` : '—'} icon={I.ThumbsDown} />
              <Stat label={t('reports.medianAck')} value={duration(d.totals.median_ack_seconds, t)} icon={I.Timer} />
              <Stat label={t('reports.acked')} value={d.totals.total ? `${Math.round((d.totals.acknowledged / d.totals.total) * 100)}%` : '—'} icon={I.CheckCheck} />
            </View>
            <Card title={t('reports.bySeverity')}>
              <StackedBars
                data={d.buckets.map((b) => ({ label: range === '24h' ? timeIst(b.start) : formatIst(b.start).slice(0, 5), parts: SEVERITY_ORDER.map((s) => ({ value: b.counts[s] ?? 0, color: c.chart[s] })) }))}
                height={140}
                summary={t('reports.chartSummary', { total: d.totals.total })}
                axisEvery={range === '24h' ? 6 : range === '7d' ? 1 : 5}
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 10 }}>
                {SEVERITY_ORDER.map((s) => (
                  <View key={s} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Icon as={SEVERITY_ICON[s]} size={12} color={c.chart[s]} />
                    <Text variant="caption" tone="muted">{`${t(`severity.${s}`)} ${d.totals.counts[s] ?? 0}`}</Text>
                  </View>
                ))}
              </View>
            </Card>
            <Card title={t('reports.outcomes')}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                <Donut
                  parts={[{ value: d.totals.acknowledged, color: c.chart.c1 }, { value: d.totals.false_alarms, color: c.chart.info }, { value: Math.max(0, d.totals.total - d.totals.acknowledged - d.totals.false_alarms), color: c.chart.high }]}
                  center={String(d.totals.total)}
                  sub={t('reports.alerts')}
                  summary={t('reports.outcomeSummary', { acked: d.totals.acknowledged, fa: d.totals.false_alarms })}
                />
                <View style={{ gap: 6, flex: 1 }}>
                  <LegendRow color={c.chart.c1} label={t('reports.legendAcked')} value={d.totals.acknowledged} />
                  <LegendRow color={c.chart.info} label={t('reports.legendFalse')} value={d.totals.false_alarms} />
                  <LegendRow color={c.chart.high} label={t('reports.legendOpen')} value={Math.max(0, d.totals.total - d.totals.acknowledged - d.totals.false_alarms)} />
                </View>
              </View>
            </Card>
          </>
        )}
      </QueryView>
      {summary.data?.alerts?.by_rule ? (
        <Group title={t('reports.topRules')}>
          {Object.entries(summary.data.alerts.by_rule).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([rule, n]) => (
            <ListRow key={rule} title={ruleLabel(rule, t)} value={String(n)} icon={I.Tag} />
          ))}
        </Group>
      ) : null}
    </Screen>
  );
}

function LegendRow({ color, label, value }: { color: string; label: string; value: number }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: color }} />
      <Text variant="label" style={{ flex: 1 }}>{label}</Text>
      <Text variant="label" weight="700">{value}</Text>
    </View>
  );
}

/* ------------------------------------------------------------------ Inbox */

export function InboxScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const q = useInbox();
  const queue = useQueuedAction();
  return (
    <Screen title={t('inbox.title')} back testID="inbox" onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <QueryView q={q} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.Bell, title: t('inbox.empty'), body: t('inbox.emptyBody') }}>
        {(d) => (
          <Group>
            {d.items.map((n) => (
              <ListRow
                key={n.id}
                title={loc(n.title, n.kind)}
                subtitle={`${loc(n.body)}${loc(n.body) ? ' · ' : ''}${formatRelative(n.created_at, t)}`}
                icon={n.kind.includes('alert') ? I.Bell : n.kind.includes('billing') ? I.Tag : n.kind.includes('health') ? I.Activity : I.Info}
                iconColor={n.read_at ? c.faint : c.primary}
                leading={n.read_at ? undefined : <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.primary }} accessibilityLabel={t('inbox.unread')} />}
                onPress={() => {
                  if (!n.read_at) void queue({ type: 'notifications.read', id: n.id }, t('inbox.markedRead'));
                  if (n.alert_id) router.push(`/alerts/${n.alert_id}`);
                }}
              />
            ))}
          </Group>
        )}
      </QueryView>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Notification settings */

const SEVS: Severity[] = ['info', 'low', 'medium', 'high', 'critical'];

function usePrefsMutation() {
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation();
  return useMutation({
    mutationFn: (p: NotificationPrefs) => api().putNotificationPrefs(p),
    onMutate: (p) => qc.setQueryData(qk.prefs, p),
    onSuccess: () => toast.show({ message: t('common.saved'), tone: 'success' }),
    onError: () => {
      toast.show({ message: t('errors.saveFailed'), tone: 'danger' });
      void qc.invalidateQueries({ queryKey: qk.prefs });
    },
  });
}

export function NotificationSettingsScreen() {
  const { t } = useTranslation();
  const q = usePrefs();
  const save = usePrefsMutation();
  const { c } = useTheme();
  return (
    <Screen title={t('notifications.title')} back testID="notification-settings">
      <QueryView q={q} skeleton={<CardSkeleton h={240} />}>
        {(p) => (
          <>
            <Group>
              <SwitchRow title={t('notifications.push')} subtitle={t('notifications.pushHint')} value={p.push_enabled} onValueChange={(v) => save.mutate({ ...p, push_enabled: v })} icon={I.BellRing} testID="push-toggle" />
            </Group>
            <Group title={t('notifications.minSeverity')} footer={t('notifications.minSeverityFoot')}>
              {SEVS.map((s) => (
                <ListRow
                  key={s}
                  title={t(`severity.${s}`)}
                  icon={SEVERITY_ICON[s]}
                  iconColor={c.sev[s]}
                  right={p.min_push_severity === s ? <Icon as={I.Check} size={18} color={c.primary} /> : undefined}
                  onPress={() => save.mutate({ ...p, min_push_severity: s })}
                />
              ))}
            </Group>
            <Group>
              <ListRow title={t('quiet.title')} subtitle={p.quiet_hours.enabled ? t('quiet.summary', { start: p.quiet_hours.start, end: p.quiet_hours.end }) : t('common.off')} icon={I.Moon} onPress={() => router.push('/settings/quiet-hours')} />
              <ListRow title={t('recipients.title')} subtitle={t('recipients.subtitle')} icon={I.Users} onPress={() => router.push('/settings/recipients')} />
              <ListRow title={t('snoozes.title')} icon={I.BellOff} onPress={() => router.push('/snoozes')} />
            </Group>
            <Text variant="caption" tone="faint">{t('notifications.whatsappNote')}</Text>
          </>
        )}
      </QueryView>
    </Screen>
  );
}

const QUIET_PRESETS = [
  { start: '22:00', end: '07:00' },
  { start: '23:00', end: '06:00' },
  { start: '21:30', end: '09:30' },
];
export function QuietHoursScreen() {
  const { t } = useTranslation();
  const q = usePrefs();
  const save = usePrefsMutation();
  return (
    <Screen title={t('quiet.title')} back testID="quiet-hours">
      <QueryView q={q} skeleton={<CardSkeleton h={200} />}>
        {(p) => (
          <>
            <Group>
              <SwitchRow title={t('quiet.enable')} subtitle={t('quiet.enableHint')} value={p.quiet_hours.enabled} onValueChange={(v) => save.mutate({ ...p, quiet_hours: { ...p.quiet_hours, enabled: v } })} icon={I.Moon} testID="quiet-toggle" />
            </Group>
            <Group title={t('quiet.window')}>
              {QUIET_PRESETS.map((w) => (
                <ListRow
                  key={w.start}
                  title={t('quiet.summary', w)}
                  right={p.quiet_hours.start === w.start && p.quiet_hours.end === w.end ? <Icon as={I.Check} size={18} /> : undefined}
                  disabled={!p.quiet_hours.enabled}
                  onPress={() => save.mutate({ ...p, quiet_hours: { ...p.quiet_hours, ...w } })}
                />
              ))}
            </Group>
            <Banner inline tone="warning" icon={I.OctagonAlert} title={t('quiet.criticalTitle')} body={t('quiet.criticalBody')} testID="quiet-critical" />
            <Text variant="caption" tone="faint">{t('quiet.timezone')}</Text>
          </>
        )}
      </QueryView>
    </Screen>
  );
}

export function RecipientsScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const q = usePolicies();
  const canEdit = useCan('alert_policy:write');
  return (
    <Screen title={t('recipients.title')} back testID="recipients">
      <Text variant="body" tone="muted">{t('recipients.explain')}</Text>
      <QueryView q={q} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.Users, title: t('recipients.none') }}>
        {(d) =>
          d.items.map((pol) => (
            <Card key={pol.id} title={pol.name} subtitle={pol.min_severity ? t('recipients.minSev', { sev: t(`severity.${pol.min_severity}`) }) : undefined} right={pol.is_default ? <Badge label={t('recipients.default')} tone="primary" /> : undefined}>
              <View style={{ gap: 12 }}>
                {pol.levels.map((lv) => (
                  <View key={lv.level} style={{ gap: 6 }}>
                    <Text variant="eyebrow" tone="faint">{t('recipients.level', { n: lv.level, when: lv.after_s ? t('escalation.after', { min: Math.round(lv.after_s / 60) }) : t('escalation.immediately') })}</Text>
                    {lv.recipients.map((r, i) => (
                      <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <Avatar name={r.name} size={30} />
                        <View style={{ flex: 1 }}>
                          <Text variant="label" weight="600">{r.name}</Text>
                          <Text variant="caption" tone="muted">{[r.role ? t(`roles.${r.role}`, { defaultValue: r.role }) : null, r.phone_last4 ? `••${r.phone_last4}` : null].filter(Boolean).join(' · ')}</Text>
                        </View>
                      </View>
                    ))}
                    <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                      {lv.channels.map((ch) => (
                        <Badge key={ch} label={t(`channels.${ch}`, { defaultValue: ch })} />
                      ))}
                    </View>
                  </View>
                ))}
              </View>
            </Card>
          ))
        }
      </QueryView>
      <Text variant="caption" tone={canEdit ? 'faint' : 'muted'}>{canEdit ? t('recipients.editOnWeb') : t('states.deniedAction')}</Text>
      <View style={{ height: 1, backgroundColor: c.borderSubtle }} />
    </Screen>
  );
}

/* ------------------------------------------------------------------ Profile & preferences */

export function ProfileScreen() {
  const { t } = useTranslation();
  const { me, signOut } = useAuth();
  const bio = useSettings((s) => s.biometricEnabled);
  const setBio = useSettings((s) => s.setBiometricEnabled);
  const haptics = useSettings((s) => s.haptics);
  const setHaptics = useSettings((s) => s.setHaptics);
  const dataSaver = useSettings((s) => s.dataSaver);
  const setDataSaver = useSettings((s) => s.setDataSaver);
  return (
    <Screen title={t('profile.title')} back testID="profile">
      <View style={{ alignItems: 'center', gap: 8, paddingVertical: 8 }}>
        <Avatar name={me?.display_name ?? '?'} size={72} tone="gold" />
        <Text variant="title">{me?.display_name}</Text>
        <Text variant="body" tone="muted">{me?.profile?.email ?? ''}</Text>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {me?.roles.map((r) => <Badge key={r} label={t(`roles.${r}`)} tone="primary" />)}
          {me?.mfa_verified ? <Badge label={t('profile.mfaOn')} tone="success" icon={I.ShieldCheck} /> : null}
        </View>
      </View>
      <Group title={t('profile.organisation')}>
        {me?.tenants.map((tn) => <ListRow key={tn.tenant_id} title={tn.name} subtitle={t(`profile.vertical.${tn.vertical ?? 'jewellery'}`, { defaultValue: tn.vertical ?? '' })} icon={I.Building2} value={tn.status === 'read_only' ? t('profile.onHold') : undefined} />)}
        <ListRow title={t('sites.title')} value={String(me?.sites.length ?? 0)} icon={I.Store} onPress={() => router.push('/sites')} />
      </Group>
      <Group title={t('profile.security')}>
        <SwitchRow title={t('settings.biometric')} subtitle={t('settings.biometricHint')} value={bio} onValueChange={setBio} icon={I.Fingerprint} />
        <ListRow title={t('sessions.title')} icon={I.Smartphone} onPress={() => router.push('/settings/sessions')} />
      </Group>
      <Group title={t('profile.device')}>
        <SwitchRow title={t('settings.haptics')} value={haptics} onValueChange={setHaptics} icon={I.Smartphone} />
        <SwitchRow title={t('settings.dataSaver')} subtitle={t('settings.dataSaverHint')} value={dataSaver} onValueChange={setDataSaver} icon={I.Gauge} />
      </Group>
      <Button label={t('auth.signOut')} icon={I.LogOut} variant="dangerOutline" full onPress={() => void signOut()} />
    </Screen>
  );
}

export function LanguageScreen() {
  const { t, i18n } = useTranslation();
  const { c } = useTheme();
  const setLanguage = useSettings((s) => s.setLanguage);
  const lang = useSettings((s) => s.language);
  const prefs = usePrefs();
  const save = usePrefsMutation();
  const pick = (l: 'en' | 'ta' | null) => {
    setLanguage(l);
    const target = l ?? (i18n.language === 'ta' ? 'ta' : 'en');
    if (prefs.data && prefs.data.locale !== target) save.mutate({ ...prefs.data, locale: target });
  };
  return (
    <Screen title={t('settings.language')} back testID="language">
      <Group footer={t('settings.languageFoot')}>
        {([null, 'en', 'ta'] as const).map((l) => (
          <ListRow
            key={String(l)}
            title={l === null ? t('settings.followDevice') : l === 'en' ? 'English' : 'தமிழ்'}
            subtitle={l === 'ta' ? 'Tamil' : l === 'en' ? 'ஆங்கிலம்' : undefined}
            icon={I.Languages}
            right={lang === l ? <Icon as={I.Check} size={18} color={c.primary} /> : undefined}
            onPress={() => pick(l)}
            testID={`language-${l ?? 'device'}`}
          />
        ))}
      </Group>
    </Screen>
  );
}

export function AppearanceScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const theme = useSettings((s) => s.theme);
  const setTheme = useSettings((s) => s.setTheme);
  const motion = useSettings((s) => s.reduceMotion);
  const setMotion = useSettings((s) => s.setReduceMotion);
  return (
    <Screen title={t('settings.appearance')} back testID="appearance">
      <Group title={t('settings.theme')} footer={t('settings.themeFoot')}>
        {(['dark', 'light', 'system'] as const).map((th) => (
          <ListRow key={th} title={t(`settings.themes.${th}`)} icon={th === 'dark' ? I.Moon : th === 'light' ? I.Sun : I.Smartphone} right={theme === th ? <Icon as={I.Check} size={18} color={c.primary} /> : undefined} onPress={() => setTheme(th)} testID={`theme-${th}`} />
        ))}
      </Group>
      <Group title={t('settings.motion')} footer={t('settings.motionFoot')}>
        {(['system', 'on', 'off'] as const).map((m) => (
          <ListRow key={m} title={t(`settings.motions.${m}`)} right={motion === m ? <Icon as={I.Check} size={18} color={c.primary} /> : undefined} onPress={() => setMotion(m)} />
        ))}
      </Group>
      <Text variant="caption" tone="faint">{t('settings.textSizeNote')}</Text>
    </Screen>
  );
}

export function SessionsScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const q = useSessions();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api().revokeSession(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.sessions });
      toast.show({ message: t('sessions.revoked'), tone: 'success' });
      setConfirm(null);
    },
  });
  return (
    <Screen title={t('sessions.title')} back testID="sessions">
      <Text variant="body" tone="muted">{t('sessions.explain')}</Text>
      <QueryView q={q} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.Smartphone, title: t('sessions.none') }}>
        {(d) => (
          <Group>
            {d.items.map((s) => (
              <ListRow
                key={s.id}
                title={s.device ?? s.user_agent ?? t('sessions.unknown')}
                subtitle={[s.city, s.ip_masked, t('sessions.lastSeen', { when: formatRelative(s.last_seen_at, t) })].filter(Boolean).join(' · ')}
                icon={s.device?.toLowerCase().includes('chrome') || s.user_agent?.includes('Mozilla') ? I.Monitor : I.Smartphone}
                iconColor={s.current ? c.primary : undefined}
                right={s.current ? <Badge label={t('sessions.thisDevice')} tone="primary" /> : <Button label={t('sessions.signOut')} variant="dangerOutline" size="sm" onPress={() => setConfirm(s.id)} />}
              />
            ))}
          </Group>
        )}
      </QueryView>
      <BottomSheet visible={!!confirm} onClose={() => setConfirm(null)} title={t('sessions.confirm')} footer={<Button label={t('sessions.signOut')} variant="destructive" full size="lg" loading={revoke.isPending} onPress={() => confirm && revoke.mutate(confirm)} />}>
        <Text variant="body" tone="muted">{t('sessions.confirmBody')}</Text>
      </BottomSheet>
    </Screen>
  );
}

export function HelpScreen() {
  const { t } = useTranslation();
  const status = usePlatformStatus();
  const loc = useLoc();
  const { c } = useTheme();
  return (
    <Screen title={t('help.title')} back testID="help">
      {status.data ? (
        <Card title={t('help.status')} right={<Badge label={t(`help.statuses.${status.data.status}`)} tone={status.data.status === 'operational' ? 'success' : 'warning'} dot />}>
          <View style={{ gap: 6 }}>
            {status.data.components.map((comp) => (
              <View key={comp.key} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text variant="label">{loc(comp.name)}</Text>
                <Text variant="caption" color={comp.status === 'operational' ? c.success : c.warning}>{t(`help.statuses.${comp.status}`, { defaultValue: comp.status })}</Text>
              </View>
            ))}
          </View>
        </Card>
      ) : null}
      <Group title={t('help.contact')}>
        <ListRow title={t('help.whatsapp')} subtitle="+91 44 4000 1234" icon={I.MessageSquare} onPress={() => void Linking.openURL('https://wa.me/914440001234').catch(() => undefined)} />
        <ListRow title={t('help.call')} subtitle={t('help.callHours')} icon={I.Phone} onPress={() => void Linking.openURL('tel:+914440001234').catch(() => undefined)} />
        <ListRow title={t('help.email')} subtitle="support@watchman.in" icon={I.Mail} onPress={() => void Linking.openURL('mailto:support@watchman.in').catch(() => undefined)} />
      </Group>
      <Group title={t('help.faq')}>
        {['q1', 'q2', 'q3', 'q4'].map((k) => (
          <FaqRow key={k} q={t(`help.faqs.${k}.q`)} a={t(`help.faqs.${k}.a`)} />
        ))}
      </Group>
    </Screen>
  );
}

function FaqRow({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <ListRow title={q} icon={open ? I.ChevronUp : I.ChevronDown} onPress={() => setOpen(!open)} chevron={false} />
      {open ? <Text variant="body" tone="muted" style={{ paddingHorizontal: 16, paddingBottom: 14 }}>{a}</Text> : null}
    </View>
  );
}

export function AboutScreen() {
  const { t } = useTranslation();
  const version = Constants.expoConfig?.version ?? '1.0.0';
  return (
    <Screen title={t('about.title')} back testID="about">
      <View style={{ alignItems: 'center', paddingVertical: 16 }}>
        <BrandLockup size={48} tagline={t('auth.tagline')} />
      </View>
      <Group>
        <ListRow title={t('about.version')} value={version} icon={I.Info} />
        <ListRow title={t('about.environment')} value={getConfig().mock ? t('about.demo') : getConfig().environment} icon={I.Server} />
        <ListRow title={t('about.privacy')} icon={I.Shield} onPress={() => void Linking.openURL('https://watchman.in/privacy').catch(() => undefined)} />
        <ListRow title={t('about.terms')} icon={I.ListChecks} onPress={() => void Linking.openURL('https://watchman.in/terms').catch(() => undefined)} />
        <ListRow title={t('about.licenses')} icon={I.Archive} />
      </Group>
      <Text variant="caption" tone="faint" center>{t('about.dpdp')}</Text>
      <Text variant="caption" tone="faint" center>© 2026 WatchMAN · Chennai</Text>
    </Screen>
  );
}

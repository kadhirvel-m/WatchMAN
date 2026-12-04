/**
 * Technician mode: jobs (list / schematic map), job detail with the step-by-step workflow,
 * sync / offline queue status and profile. Everything a technician enters is kept on the
 * device first (job store + submission queue) so a basement with no signal is fine.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import Svg, { Circle, Line, Rect, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';

import type { Job } from '@/api/types';
import { useAuth } from '@/auth/AuthProvider';
import { useJob, useJobs } from '@/data/queries';
import { Badge } from '@/ds/Badge';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Avatar, Group, ListRow, ProgressBar, Segmented } from '@/ds/controls';
import { Icon, I, type LucideIcon } from '@/ds/icons';
import { CardSkeleton, EmptyState, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { radius } from '@/ds/tokens';
import { dayIst, formatIst, formatRelative, timeIst } from '@/lib/time';
import { useIsOnline } from '@/offline/network';
import { useSettings } from '@/settings/store';
import { STEP_KEYS, useJobProgress, useJobStore, type StepKey } from '@/technician/jobStore';
import { getQueue, useQueueItems } from '@/technician/queueRuntime';
import { QueryView } from '@/wm/QueryView';
import { Screen } from '@/wm/Screen';

/** Submitted (signed, awaiting office approval) and completed jobs are both done for the technician. */
const isDone = (s: string) => s === 'completed' || s === 'submitted';

const STEP_ICON: Record<StepKey, LucideIcon> = { survey: I.ListChecks, bandwidth: I.Gauge, install: I.Wrench, commission: I.ScanSearch, recorder: I.HardDrive, parts: I.Package, signature: I.PenLine };
const STEP_ROUTE: Record<StepKey, string> = { survey: '/survey', bandwidth: '/bandwidth', install: '/install', commission: '/commission', recorder: '/recorder-check', parts: '/parts', signature: '/signature' };
/** Which steps apply to which job kind. */
export const STEPS_FOR: Record<Job['kind'], StepKey[]> = {
  survey: ['survey', 'bandwidth', 'signature'],
  install: ['bandwidth', 'install', 'commission', 'recorder', 'parts', 'signature'],
  maintenance: ['recorder', 'commission', 'parts', 'signature'],
};

/* ------------------------------------------------------------------ jobs */

export function JobsScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { me } = useAuth();
  const q = useJobs();
  const [view, setView] = useState<'list' | 'map'>('list');
  const all = useJobStore((s) => s.jobs);
  const jobs = useMemo(() => (q.data?.items ?? []).slice().sort((a, b) => (isDone(a.status) ? 1 : 0) - (isDone(b.status) ? 1 : 0) || (a.priority === 'urgent' ? -1 : 0) - (b.priority === 'urgent' ? -1 : 0)), [q.data]);
  const today = jobs.filter((j) => !isDone(j.status) && j.status !== 'cancelled');
  return (
    <Screen
      large
      title={t('tech.jobs.title')}
      eyebrow={t('tech.jobs.hello', { name: (me?.display_name ?? '').split(' ')[0] })}
      testID="jobs"
      onRefresh={() => void q.refetch()}
      refreshing={q.isRefetching}
      header={<Segmented value={view} onChange={setView} options={[{ value: 'list', label: t('tech.jobs.list'), icon: I.List }, { value: 'map', label: t('tech.jobs.map'), icon: I.MapIcon }]} testID="jobs-view" />}
    >
      <QueryView q={q} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.Wrench, title: t('tech.jobs.empty'), body: t('tech.jobs.emptyBody') }}>
        {() =>
          view === 'map' ? (
            <JobsMap jobs={today} />
          ) : (
            <View style={{ gap: 10 }}>
              <Text variant="caption" tone="muted">{t('tech.jobs.summary', { count: today.length })}</Text>
              {jobs.map((j) => {
                const steps = STEPS_FOR[j.kind];
                const done = steps.filter((s) => all[j.job_id]?.steps[s]).length;
                return (
                  <Card key={j.job_id} onPress={() => router.push(`/job/${j.job_id}`)} testID={`job-${j.job_id}`} tone={j.priority === 'urgent' && !isDone(j.status) ? 'warning' : 'default'}>
                    <View style={{ flexDirection: 'row', gap: 12 }}>
                      <View style={{ width: 40, height: 40, borderRadius: 10, backgroundColor: c.surface2, borderWidth: 1, borderColor: c.border, alignItems: 'center', justifyContent: 'center' }}>
                        <Icon as={j.kind === 'survey' ? I.ListChecks : j.kind === 'install' ? I.Wrench : I.HardDrive} size={20} color={c.primary} />
                      </View>
                      <View style={{ flex: 1, gap: 3 }}>
                        <Text variant="h3" numberOfLines={1}>{j.site_name}</Text>
                        <Text variant="caption" tone="muted" numberOfLines={1}>{`${j.tenant_name} · ${t(`tech.kind.${j.kind}`)}`}</Text>
                        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                          <Badge label={t(`tech.status.${j.status}`)} tone={isDone(j.status) ? 'success' : j.status === 'in_progress' ? 'primary' : 'neutral'} />
                          {j.priority === 'urgent' && !isDone(j.status) ? <Badge label={t('tech.urgent')} tone="warning" icon={I.Zap} /> : null}
                          {j.scheduled_for ? <Badge label={`${dayIst(j.scheduled_for)} ${timeIst(j.scheduled_for)}`} icon={I.Clock} /> : null}
                          {j.distance_km !== null && j.distance_km !== undefined ? <Badge label={`${j.distance_km} km`} icon={I.Navigation} /> : null}
                        </View>
                      </View>
                    </View>
                    {!isDone(j.status) ? (
                      <View style={{ marginTop: 12, gap: 4 }}>
                        <ProgressBar value={done / steps.length} />
                        <Text variant="caption" tone="faint">{t('tech.steps', { done, total: steps.length })}</Text>
                      </View>
                    ) : null}
                  </Card>
                );
              })}
            </View>
          )
        }
      </QueryView>
    </Screen>
  );
}

/** Schematic map: pins placed by relative lat/lng (not a basemap — no tiles offline). */
function JobsMap({ jobs }: { jobs: Job[] }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const pts = jobs.filter((j) => j.latitude && j.longitude);
  const local = pts.filter((j) => (j.distance_km ?? 0) < 50);
  const far = pts.filter((j) => (j.distance_km ?? 0) >= 50);
  const lat = local.map((j) => j.latitude!);
  const lng = local.map((j) => j.longitude!);
  const [minLat, maxLat, minLng, maxLng] = [Math.min(...lat) - 0.02, Math.max(...lat) + 0.02, Math.min(...lng) - 0.03, Math.max(...lng) + 0.03];
  const X = (v: number) => 30 + ((v - minLng) / (maxLng - minLng || 1)) * 300;
  const Y = (v: number) => 30 + (1 - (v - minLat) / (maxLat - minLat || 1)) * 200;
  return (
    <View style={{ gap: 10 }} testID="jobs-map">
      <View style={{ borderRadius: radius.lg, overflow: 'hidden', borderWidth: 1, borderColor: c.border, backgroundColor: c.inset }}>
        <Svg width="100%" height={260} viewBox="0 0 360 260" accessible={false}>
          <Rect x={0} y={0} width={360} height={260} fill={c.inset} />
          {Array.from({ length: 10 }, (_, i) => <Line key={`v${i}`} x1={i * 40} x2={i * 40} y1={0} y2={260} stroke={c.border} strokeWidth={1} />)}
          {Array.from({ length: 7 }, (_, i) => <Line key={`h${i}`} x1={0} x2={360} y1={i * 40} y2={i * 40} stroke={c.border} strokeWidth={1} />)}
          <Line x1={340} x2={360} y1={0} y2={260} stroke={c.info} strokeOpacity={0.25} strokeWidth={30} />
          <SvgText x={318} y={250} fontSize={9} fill={c.faint}>{t('tech.map.sea')}</SvgText>
          <Circle cx={X(80.235)} cy={Y(13.04)} r={6} fill={c.info} />
          <SvgText x={X(80.235) + 9} y={Y(13.04) + 3} fontSize={10} fill={c.info}>{t('tech.map.you')}</SvgText>
          {local.map((j) => (
            <Circle key={j.job_id} cx={X(j.longitude!)} cy={Y(j.latitude!)} r={11} fill={j.priority === 'urgent' ? c.warning : c.primary} stroke={c.background} strokeWidth={2} />
          ))}
          {local.map((j, i) => (
            <SvgText key={`n${j.job_id}`} x={X(j.longitude!)} y={Y(j.latitude!) + 4} fontSize={11} fontWeight="700" fill={c.primaryForeground} textAnchor="middle">{i + 1}</SvgText>
          ))}
        </Svg>
        <View style={{ position: 'absolute', left: 8, top: 8, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: c.surface }}>
          <Text variant="caption" tone="muted">{t('tech.map.schematic')}</Text>
        </View>
      </View>
      {local.map((j, i) => (
        <ListRow
          key={j.job_id}
          title={`${i + 1}. ${j.site_name}`}
          subtitle={`${j.distance_km ?? '—'} km · ${j.scheduled_for ? timeIst(j.scheduled_for) : ''}`}
          icon={I.MapPin}
          iconColor={j.priority === 'urgent' ? c.warning : c.primary}
          right={<Button label={t('tech.directions')} icon={I.Navigation} variant="secondary" size="sm" onPress={() => void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${j.latitude},${j.longitude}`).catch(() => undefined)} />}
          onPress={() => router.push(`/job/${j.job_id}`)}
        />
      ))}
      {far.length ? <Text variant="caption" tone="faint">{t('tech.map.far', { count: far.length, names: far.map((j) => j.site_name).join(', ') })}</Text> : null}
    </View>
  );
}

/* ------------------------------------------------------------------ job detail */

export function JobDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const { c } = useTheme();
  const q = useJob(id ?? '');
  const [p] = useJobProgress(id ?? '');
  const job = q.data;
  if (!job) {
    return (
      <Screen title={t('tech.job')} back testID="job-detail">
        {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <CardSkeleton h={200} />}
      </Screen>
    );
  }
  const steps = STEPS_FOR[job.kind];
  const done = steps.filter((s) => p.steps[s]).length;
  const next = steps.find((s) => !p.steps[s]);
  return (
    <Screen title={job.site_name} subtitle={`${job.tenant_name} · ${t(`tech.kind.${job.kind}`)}`} back testID="job-detail" onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      {p.completion === 'pending' ? <Banner inline tone="warning" icon={I.CloudUpload} title={t('tech.completionPending')} body={t('tech.completionPendingBody')} /> : null}
      {isDone(job.status) || p.completion === 'done' ? <Banner inline tone="success" icon={I.CircleCheck} title={t('tech.completed')} /> : null}
      <Card>
        <View style={{ gap: 8 }}>
          {job.address ? <Row icon={I.MapPin} text={job.address} /> : null}
          {job.contact_name ? <Row icon={I.User} text={`${job.contact_name}${job.contact_phone_last4 ? ` · ••${job.contact_phone_last4}` : ''}`} /> : null}
          {job.scheduled_for ? <Row icon={I.Clock} text={formatIst(job.scheduled_for)} /> : null}
          {job.cameras_planned ? <Row icon={I.Video} text={t('tech.camerasPlanned', { count: job.cameras_planned })} /> : null}
          {job.notes ? (
            <View style={{ padding: 10, borderRadius: 8, backgroundColor: c.goldMuted, marginTop: 4 }}>
              <Text variant="label" tone="gold">{job.notes}</Text>
            </View>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
          <View style={{ flex: 1 }}>
            <Button label={t('tech.directions')} icon={I.Navigation} variant="secondary" full onPress={() => void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${job.latitude},${job.longitude}`).catch(() => undefined)} />
          </View>
          <View style={{ flex: 1 }}>
            <Button label={t('tech.callContact')} icon={I.Phone} variant="secondary" full onPress={() => void Linking.openURL('tel:+914440001234').catch(() => undefined)} />
          </View>
        </View>
      </Card>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text variant="eyebrow" tone="faint">{t('tech.workflow')}</Text>
          <Text variant="caption" tone="muted">{t('tech.steps', { done, total: steps.length })}</Text>
        </View>
        <ProgressBar value={done / steps.length} />
      </View>
      <View style={{ gap: 8 }}>
        {steps.map((s, i) => {
          const ok = !!p.steps[s];
          const isNext = s === next;
          return (
            <Pressable
              key={s}
              onPress={() => router.push(`${STEP_ROUTE[s]}/${job.job_id}` as never)}
              accessibilityRole="button"
              accessibilityLabel={`${i + 1}. ${t(`tech.step.${s}.title`)}, ${ok ? t('tech.done') : isNext ? t('tech.next') : t('tech.todo')}`}
              testID={`step-${s}`}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.lg, borderWidth: 1, borderColor: isNext ? c.primary : c.border, backgroundColor: pressed ? c.surface2 : isNext ? c.accent : c.surface })}
            >
              <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: ok ? c.successBg : c.surface2, borderWidth: 1, borderColor: ok ? c.success : c.border }}>
                {ok ? <Icon as={I.Check} size={16} color={c.success} /> : <Icon as={STEP_ICON[s]} size={16} color={isNext ? c.primary : c.muted} />}
              </View>
              <View style={{ flex: 1 }}>
                <Text variant="label" weight="600">{`${i + 1}. ${t(`tech.step.${s}.title`)}`}</Text>
                <Text variant="caption" tone="muted">{t(`tech.step.${s}.body`)}</Text>
              </View>
              {isNext ? <Badge label={t('tech.next')} tone="primary" /> : <Icon as={I.ChevronRight} size={18} color={c.faint} />}
            </Pressable>
          );
        })}
      </View>
      <Group>
        <ListRow title={t('connector.title')} icon={I.Router} onPress={() => router.push(`/connector/${job.job_id}`)} />
        <ListRow title={t('guide.title')} icon={I.BadgeCheck} onPress={() => router.push('/guide')} />
      </Group>
    </Screen>
  );
}

function Row({ icon, text }: { icon: LucideIcon; text: string }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
      <Icon as={icon} size={15} color={c.muted} />
      <Text variant="body" style={{ flex: 1 }}>{text}</Text>
    </View>
  );
}

/* ------------------------------------------------------------------ sync */

export function SyncScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const items = useQueueItems();
  const online = useIsOnline();
  const jobs = useJobStore((s) => s.jobs);
  const pending = Object.entries(jobs).filter(([, p]) => p.completion === 'pending');
  const photos = items.reduce((n, i) => n + i.photos.length, 0);
  const uploaded = items.reduce((n, i) => n + i.photos.filter((p) => p.storageKey).length, 0);
  return (
    <Screen large title={t('queue.title')} testID="sync">
      <Card tone={online ? 'default' : 'warning'}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Icon as={online ? I.Wifi : I.WifiOff} size={22} color={online ? c.success : c.warning} />
          <View style={{ flex: 1 }}>
            <Text variant="h3">{online ? t('queue.online') : t('queue.offline')}</Text>
            <Text variant="caption" tone="muted">{items.length || pending.length ? t('queue.waiting', { count: items.length + pending.length }) : t('queue.allSynced')}</Text>
          </View>
        </View>
        {photos ? (
          <View style={{ marginTop: 12, gap: 4 }}>
            <ProgressBar value={uploaded / photos} />
            <Text variant="caption" tone="faint">{t('queue.photos', { done: uploaded, total: photos })}</Text>
          </View>
        ) : null}
        {items.length ? <Button label={t('queue.syncNow')} icon={I.RefreshCw} variant="primary" full disabled={!online} onPress={() => void getQueue().process({ force: true })} testID="sync-now" /> : null}
      </Card>
      {items.length === 0 && pending.length === 0 ? <EmptyState icon={I.CloudUpload} title={t('queue.empty')} body={t('queue.emptyBody')} /> : null}
      {items.map((item) => (
        <Card key={item.id} title={t('queue.item', { model: item.survey.dvr.model, photos: item.photos.length })} subtitle={formatRelative(new Date(item.createdAt).toISOString(), t)} right={<Badge label={t(`queue.status.${item.status}`)} tone={item.status === 'failed' ? 'danger' : 'warning'} />}>
          <Text variant="caption" tone="muted">{t('queue.progress', { done: item.photos.filter((p) => p.storageKey).length, total: item.photos.length, attempts: item.attempts })}</Text>
          {item.lastError ? <Text variant="caption" tone="danger">{t(`errors.${item.lastError}`, { defaultValue: item.lastError })}</Text> : null}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <View style={{ flex: 1 }}>
              <Button label={t('common.retry')} variant="secondary" full disabled={!online || item.status === 'sending'} onPress={() => void getQueue().retryNow(item.id)} testID={`retry-${item.id}`} />
            </View>
            {item.status === 'failed' ? (
              <View style={{ flex: 1 }}>
                <Button label={t('queue.discard')} variant="dangerOutline" full onPress={() => void getQueue().discard(item.id)} />
              </View>
            ) : null}
          </View>
        </Card>
      ))}
      {pending.map(([jobId]) => (
        <ListRow key={jobId} title={t('queue.completion', { job: jobId })} subtitle={t('tech.completionPendingBody')} icon={I.PenLine} onPress={() => router.push(`/signature/${jobId}`)} />
      ))}
      <Text variant="caption" tone="faint">{t('queue.secureNote')}</Text>
    </Screen>
  );
}

/* ------------------------------------------------------------------ profile */

export function TechProfileScreen() {
  const { t, i18n } = useTranslation();
  const { me, signOut } = useAuth();
  const theme = useSettings((s) => s.theme);
  const setTheme = useSettings((s) => s.setTheme);
  const setLanguage = useSettings((s) => s.setLanguage);
  return (
    <Screen large title={t('tech.tabs.profile')} testID="tech-profile">
      <View style={{ alignItems: 'center', gap: 8 }}>
        <Avatar name={me?.display_name ?? '?'} size={72} tone="primary" />
        <Text variant="title">{me?.display_name}</Text>
        <Text variant="body" tone="muted">{me?.profile?.email ?? ''}</Text>
        <Badge label={t('roles.technician')} tone="primary" icon={I.Wrench} />
      </View>
      <Group title={t('settings.language')}>
        <Segmented value={i18n.language === 'ta' ? 'ta' : 'en'} onChange={(l) => setLanguage(l)} options={[{ value: 'en', label: 'English' }, { value: 'ta', label: 'தமிழ்' }]} />
      </Group>
      <Group title={t('settings.theme')}>
        <Segmented value={theme} onChange={setTheme} options={[{ value: 'dark', label: t('settings.themes.dark') }, { value: 'light', label: t('settings.themes.light') }, { value: 'system', label: t('settings.themes.system') }]} />
      </Group>
      <Group>
        <ListRow title={t('guide.title')} icon={I.BadgeCheck} onPress={() => router.push('/guide')} />
        <ListRow title={t('help.title')} icon={I.CircleHelp} onPress={() => void Linking.openURL('tel:+914440001234').catch(() => undefined)} subtitle={t('tech.helpDesk')} />
      </Group>
      <Button label={t('auth.signOut')} icon={I.LogOut} variant="dangerOutline" full onPress={() => void signOut()} testID="sign-out" />
    </Screen>
  );
}

export { STEP_KEYS };

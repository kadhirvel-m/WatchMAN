/**
 * Sites and camera health: site list, site detail (cameras, recorder, bandwidth, issues),
 * recorder health (BL-01: HDDs, per-channel recording coverage, clock drift, plain fixes),
 * evidence escrow (BL-02: off-site keyframe buffer that survives a stolen DVR) and
 * image-quality issues (BL-20: blur / dirty lens / IR / exposure with a before/after score).
 */
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useBandwidth, useCameras, useEscrow, useEscrowObjects, useQuality, useRecorderHealth, useRecorders, useSiteHealth, useSites } from '@/data/queries';
import { Badge } from '@/ds/Badge';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Meter, Sparkline } from '@/ds/charts';
import { Group, ListRow, ProgressBar } from '@/ds/controls';
import { Icon, I } from '@/ds/icons';
import { CardSkeleton, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { formatRelative, timeIst } from '@/lib/time';
import { bytes, rupees, useLoc } from '@/wm/format';
import { SnapshotView } from '@/wm/media';
import { QueryView } from '@/wm/QueryView';
import { Screen } from '@/wm/Screen';

import { cameraStatusColor } from './LiveScreen';

export function SitesScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const sites = useSites();
  const cams = useCameras();
  const escrow = useEscrow();
  return (
    <Screen title={t('sites.title')} back testID="sites" onRefresh={() => void Promise.all([sites.refetch(), cams.refetch()])} refreshing={sites.isRefetching}>
      <QueryView q={sites} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.Store, title: t('sites.none'), body: t('common.noSite') }}>
        {(d) =>
          d.items.map((s) => {
            const list = (cams.data?.items ?? []).filter((x) => x.site_id === s.site_id);
            const online = list.filter((x) => x.status === 'online').length;
            const bad = list.length - online;
            const esc = escrow.data?.items.find((e) => e.site_id === s.site_id);
            return (
              <Card key={s.site_id} onPress={() => router.push(`/site/${s.site_id}`)} testID={`site-${s.site_id}`} tone={bad ? 'warning' : 'default'}>
                <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                  <View style={{ width: 40, height: 40, borderRadius: 10, backgroundColor: c.surface2, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.border }}>
                    <Icon as={s.kind === 'warehouse' ? I.Building2 : I.Store} size={20} color={c.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text variant="h3">{s.name}</Text>
                    <Text variant="caption" tone="muted">{[s.city, s.code].filter(Boolean).join(' · ')}</Text>
                  </View>
                  <Icon as={I.ChevronRight} size={18} color={c.faint} />
                </View>
                <View style={{ marginTop: 12, gap: 6 }}>
                  <Meter parts={[{ value: online, color: c.success }, { value: bad, color: c.warning }]} />
                  <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                    <Badge label={t('sites.camerasOnline', { online, total: list.length })} tone={bad ? 'warning' : 'success'} icon={I.Video} />
                    {esc ? <Badge label={t(`escrow.status.${esc.status}`)} tone={esc.status === 'ok' ? 'primary' : 'warning'} icon={I.CloudUpload} /> : null}
                  </View>
                </View>
              </Card>
            );
          })
        }
      </QueryView>
      <Group>
        <ListRow title={t('escrow.title')} subtitle={t('escrow.subtitle')} icon={I.CloudUpload} onPress={() => router.push('/escrow')} />
        <ListRow title={t('quality.title')} subtitle={t('quality.subtitle')} icon={I.ScanLine} onPress={() => router.push('/quality')} />
      </Group>
    </Screen>
  );
}

export function SiteDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const health = useSiteHealth(id ?? '');
  const cams = useCameras(id);
  const recs = useRecorders(id);
  const bw = useBandwidth(id ?? '');
  const h = health.data;
  return (
    <Screen title={h?.name ?? t('sites.site')} subtitle={h ? t(`sites.status.${h.status}`) : undefined} back testID="site-detail" onRefresh={() => void Promise.all([health.refetch(), cams.refetch()])} refreshing={health.isRefetching}>
      {h === undefined ? (
        health.error ? <ErrorState error={health.error} onRetry={() => void health.refetch()} /> : <CardSkeleton h={140} />
      ) : (
        <>
          {h.status === 'offline' ? <Banner inline tone="danger" icon={I.WifiOff} title={t('sites.offlineTitle')} body={t('sites.offlineBody', { when: h.last_heartbeat_at ? formatRelative(h.last_heartbeat_at, t) : '—' })} /> : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <MiniStat label={t('sites.cameras')} value={`${h.cameras_online}/${h.cameras_total}`} tone={h.cameras_online < h.cameras_total ? c.warning : c.success} />
            <MiniStat label={t('sites.uplink')} value={h.upload_mbps ? `${h.upload_mbps} Mbps` : '—'} />
            <MiniStat label={t('sites.heartbeat')} value={h.last_heartbeat_at ? timeIst(h.last_heartbeat_at) : '—'} />
          </View>
          {h.issues.length ? (
            <Card title={t('sites.issues')} icon={<Icon as={I.TriangleAlert} size={18} color={c.warning} />}>
              <View style={{ gap: 10 }}>
                {h.issues.map((iss, i) => (
                  <View key={i} style={{ gap: 2 }}>
                    <Text variant="label" weight="600">{loc(iss.message)}</Text>
                    <Text variant="caption" tone="muted">{t('sites.since', { when: formatRelative(iss.since, t) })}</Text>
                  </View>
                ))}
              </View>
            </Card>
          ) : null}
        </>
      )}
      <Group title={t('sites.cameras')}>
        {(cams.data?.items ?? []).map((cam) => (
          <ListRow
            key={cam.camera_id}
            title={cam.name}
            subtitle={[t(`cameraStatus.${cam.status}`), cam.reason].filter(Boolean).join(' · ')}
            leading={<View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: cameraStatusColor(c, cam.status) }} />}
            onPress={() => router.push(`/camera/${cam.camera_id}`)}
          />
        ))}
      </Group>
      <Group title={t('recorder.title')}>
        {(recs.data?.items ?? []).map((r) => (
          <ListRow key={r.recorder_id} title={r.name} subtitle={[r.vendor, r.model, t('recorder.channels', { count: r.channels ?? 0 })].filter(Boolean).join(' · ')} icon={I.HardDrive} iconColor={r.status === 'online' ? c.success : c.warning} value={t(`recorder.status.${r.status ?? 'unknown'}`, { defaultValue: r.status ?? '' })} onPress={() => router.push(`/recorder/${r.recorder_id}`)} />
        ))}
      </Group>
      {bw.data ? (
        <Card title={t('bandwidth.title')} subtitle={t(`bandwidth.mode.${bw.data.mode}`)} icon={<Icon as={I.Gauge} size={18} color={c.primary} />}>
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' }}>
              <Text variant="num">{bw.data.month_used_gb.toFixed(0)}<Text variant="label" tone="faint"> GB</Text></Text>
              <Sparkline data={bw.data.daily.map((d) => d.gb)} width={120} height={32} />
            </View>
            {bw.data.month_cap_gb ? <ProgressBar value={bw.data.month_used_gb / bw.data.month_cap_gb} label={t('bandwidth.ofCap', { cap: bw.data.month_cap_gb })} color={bw.data.month_projected_gb > bw.data.month_cap_gb ? c.warning : c.primary} /> : null}
            <Text variant="caption" tone="muted">{t('bandwidth.projected', { gb: bw.data.month_projected_gb.toFixed(0) })}</Text>
          </View>
        </Card>
      ) : null}
    </Screen>
  );
}

function MiniStat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  const { c } = useTheme();
  return (
    <View style={{ flex: 1, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, gap: 2 }} accessible accessibilityLabel={`${label}, ${value}`}>
      <Text variant="caption" tone="muted" numberOfLines={1}>{label}</Text>
      <Text variant="h3" color={tone} numberOfLines={1}>{value}</Text>
    </View>
  );
}

export function RecorderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const q = useRecorderHealth(id);
  const recs = useRecorders();
  const cams = useCameras();
  const rec = recs.data?.items.find((r) => r.recorder_id === id);
  const camName = (cid?: string | null, ch?: number) => cams.data?.items.find((x) => x.camera_id === cid)?.name ?? t('recorder.channel', { n: ch });
  return (
    <Screen title={rec?.name ?? t('recorder.title')} subtitle={[rec?.vendor, rec?.model].filter(Boolean).join(' · ')} back testID="recorder" onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <QueryView q={q}>
        {(h) => (
          <>
            <Card tone={h.status === 'critical' ? 'danger' : h.status === 'warning' ? 'warning' : 'default'}>
              <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                <Icon as={h.status === 'ok' ? I.CircleCheck : I.TriangleAlert} size={24} color={h.status === 'ok' ? c.success : h.status === 'critical' ? c.destructive : c.warning} />
                <View style={{ flex: 1 }}>
                  <Text variant="h3">{t(`recorder.health.${h.status}`)}</Text>
                  <Text variant="caption" tone="muted">{h.checked_at ? t('recorder.checked', { when: formatRelative(h.checked_at, t) }) : ''}</Text>
                </View>
              </View>
            </Card>
            {h.issues.map((iss, i) => (
              <Card key={i} tone={iss.severity === 'critical' ? 'danger' : 'warning'} title={t(`recorder.issue.${iss.code}`)} subtitle={t('sites.since', { when: formatRelative(iss.since, t) })}>
                <Text variant="caption" tone="faint">{t('recorder.howToFix')}</Text>
                <Text variant="body">{loc(iss.fix)}</Text>
                {iss.ticket_id ? <Badge label={t('recorder.ticket', { id: iss.ticket_id })} icon={I.Wrench} tone="info" /> : null}
              </Card>
            ))}
            <Card title={t('recorder.disks')}>
              <View style={{ gap: 12 }}>
                {h.hdds.map((d) => (
                  <View key={d.slot} style={{ gap: 4 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text variant="label" weight="600">{t('recorder.disk', { n: d.slot })}</Text>
                      <Text variant="caption" tone={d.status === 'ok' ? 'muted' : 'danger'}>{t(`recorder.hdd.${d.status}`)}</Text>
                    </View>
                    <ProgressBar value={d.capacity_gb ? 1 - d.free_gb / d.capacity_gb : 0} color={d.status === 'ok' ? c.primary : c.destructive} />
                    <Text variant="caption" tone="faint">{t('recorder.free', { free: d.free_gb, total: d.capacity_gb })}</Text>
                  </View>
                ))}
                {h.clock_drift_s !== null && h.clock_drift_s !== undefined ? (
                  <Text variant="caption" tone={Math.abs(h.clock_drift_s) > 60 ? 'warning' : 'muted'}>{t('recorder.drift', { s: h.clock_drift_s })}</Text>
                ) : null}
              </View>
            </Card>
            <Card title={t('recorder.coverage')} subtitle={t('recorder.coverageSub')}>
              <View style={{ gap: 10 }}>
                {h.channels.map((ch) => (
                  <View key={ch.channel} style={{ gap: 4 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                      <Text variant="label" numberOfLines={1} style={{ flex: 1 }}>{camName(ch.camera_id, ch.channel)}</Text>
                      <Text variant="caption" weight="600" tone={!ch.recording ? 'danger' : (ch.coverage_pct_24h ?? 100) < 95 ? 'warning' : 'success'}>
                        {ch.recording ? `${Math.round(ch.coverage_pct_24h ?? 100)}%` : t('recorder.notRecording')}
                      </Text>
                    </View>
                    <ProgressBar value={(ch.coverage_pct_24h ?? 0) / 100} color={!ch.recording ? c.destructive : (ch.coverage_pct_24h ?? 100) < 95 ? c.warning : c.success} height={4} />
                  </View>
                ))}
              </View>
            </Card>
          </>
        )}
      </QueryView>
    </Screen>
  );
}

export function EscrowScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const q = useEscrow();
  const objs = useEscrowObjects();
  return (
    <Screen title={t('escrow.title')} back testID="escrow" onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <Banner inline tone="info" icon={I.ShieldCheck} title={t('escrow.explainTitle')} body={t('escrow.explain')} />
      <QueryView q={q} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.CloudOff, title: t('escrow.none') }}>
        {(d) =>
          d.items.map((s) => (
            <Card key={s.site_id} title={s.site_name} tone={s.status === 'recorder_offline' ? 'warning' : 'default'} right={<Badge label={t(`escrow.status.${s.status}`)} tone={s.status === 'ok' ? 'success' : s.status === 'disabled' ? 'neutral' : 'warning'} dot />}>
              <View style={{ gap: 8 }}>
                {s.status === 'recorder_offline' ? <Text variant="body" tone="warning">{t('escrow.recorderOffline')}</Text> : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
                  <Fact label={t('escrow.buffer')} value={t('escrow.hours', { count: s.buffer_hours })} />
                  <Fact label={t('escrow.cameras')} value={`${s.cameras_escrowed}/${s.cameras_total}`} />
                  <Fact label={t('escrow.objects')} value={String(s.objects_24h)} />
                  <Fact label={t('escrow.month')} value={`${bytes(s.bytes_month)} · ${rupees(s.cost_month_paise)}`} />
                </View>
                <Text variant="caption" tone="muted">{s.last_keyframe_at ? t('escrow.lastKeyframe', { when: formatRelative(s.last_keyframe_at, t) }) : ''}</Text>
              </View>
            </Card>
          ))
        }
      </QueryView>
      {objs.data?.items.length ? (
        <Group title={t('escrow.recent')}>
          {objs.data.items.slice(0, 6).map((o) => (
            <ListRow key={o.id} title={o.camera_name ?? o.kind} subtitle={`${timeIst(o.at)} · ${bytes(o.size_bytes)} · ${o.sha256.slice(0, 10)}…`} icon={o.locked_until ? I.Lock : I.ImageIcon} iconColor={o.locked_until ? c.info : undefined} />
          ))}
        </Group>
      ) : null}
    </Screen>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ minWidth: 120 }}>
      <Text variant="caption" tone="faint">{label}</Text>
      <Text variant="label" weight="600">{value}</Text>
    </View>
  );
}

export function QualityScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const q = useQuality();
  return (
    <Screen title={t('quality.title')} back testID="quality" onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <Text variant="body" tone="muted">{t('quality.explain')}</Text>
      <QueryView q={q} isEmpty={(d) => d.cameras.length === 0} empty={{ icon: I.ScanLine, title: t('quality.none') }}>
        {(d) => {
          const sorted = [...d.cameras].sort((a, b) => (a.score ?? 100) - (b.score ?? 100));
          const poor = sorted.filter((x) => x.status === 'poor' || x.status === 'fair');
          return (
            <>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <MiniStat label={t('quality.good')} value={String(d.cameras.filter((x) => x.status === 'good').length)} tone={c.success} />
                <MiniStat label={t('quality.fair')} value={String(d.cameras.filter((x) => x.status === 'fair').length)} tone={c.warning} />
                <MiniStat label={t('quality.poor')} value={String(d.cameras.filter((x) => x.status === 'poor').length)} tone={c.destructive} />
              </View>
              {poor.map((cam) => (
                <Card key={cam.camera_id} padded={false} testID={`quality-${cam.camera_id}`}>
                  <View style={{ flexDirection: 'row', gap: 12, padding: 12 }}>
                    <View style={{ width: 112 }}>
                      <SnapshotView kind="general" seed={cam.camera_id} label={cam.name} />
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text variant="label" weight="600">{cam.name}</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                        <Text variant="h2" color={cam.status === 'poor' ? c.destructive : c.warning}>{cam.score ?? '—'}</Text>
                        {cam.previous_score !== null && cam.previous_score !== undefined ? <Text variant="caption" tone="faint">{t('quality.was', { score: cam.previous_score })}</Text> : null}
                      </View>
                      <View style={{ flexDirection: 'row', gap: 4, flexWrap: 'wrap' }}>
                        {cam.issues.map((iss) => (
                          <Badge key={iss} label={t(`quality.issue.${iss}`, { defaultValue: iss })} tone={cam.status === 'poor' ? 'danger' : 'warning'} />
                        ))}
                      </View>
                    </View>
                  </View>
                  <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 6 }}>
                    <Text variant="caption" tone="muted">{t(`quality.fix.${cam.issues[0] ?? 'generic'}`, { defaultValue: t('quality.fix.generic') })}</Text>
                    {cam.ticket_id ? <Badge label={t('recorder.ticket', { id: cam.ticket_id })} icon={I.Wrench} tone="info" /> : <Button label={t('quality.requestVisit')} variant="secondary" size="sm" icon={I.Wrench} onPress={() => router.push('/help')} />}
                  </View>
                </Card>
              ))}
              <Group title={t('quality.allCameras')}>
                {sorted.filter((x) => x.status === 'good' || x.status === 'unknown').map((cam) => (
                  <ListRow key={cam.camera_id} title={cam.name} value={cam.score !== null && cam.score !== undefined ? String(cam.score) : '—'} icon={I.CircleCheck} iconColor={c.success} />
                ))}
              </Group>
            </>
          );
        }}
      </QueryView>
    </Screen>
  );
}

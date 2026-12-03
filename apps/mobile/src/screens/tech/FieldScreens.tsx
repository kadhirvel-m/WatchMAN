/**
 * Technician field workflow: survey, bandwidth test, install checklist, camera commissioning
 * (stream test, snapshot, zone sketch, placement score — BL-36), recorder health check, parts
 * used, customer signature, connector enrolment and the placement guide.
 *
 * Everything entered is kept on the device (job store / submission queue) so work continues
 * with no signal; network-only actions (DVR probe, speed test, scoring) say so when offline.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { DVR_BRANDS, getApi, type ChecklistItem, type DvrBrand, type DvrTestResult, type Job } from '@/api';
import type { PlacementScore } from '@/api/types-ext';
import { useCameras, useJob, useParts, useRecorderHealth, useRecorders } from '@/data/queries';
import { Badge } from '@/ds/Badge';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Chip, ChipRow, Group, ListRow, ProgressBar, Segmented, SwitchRow, TextField } from '@/ds/controls';
import { Icon, I, type LucideIcon } from '@/ds/icons';
import { CardSkeleton, EmptyState, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { useToast } from '@/ds/Toast';
import { radius } from '@/ds/tokens';
import { formatIst, formatRelative } from '@/lib/time';
import { useIsOnline } from '@/offline/network';
import { sendCompletion } from '@/technician/completion';
import { useJobProgress, type StepKey } from '@/technician/jobStore';
import { getQueue } from '@/technician/queueRuntime';
import { measureUploadMbps, requiredMbps } from '@/technician/speedTest';
import { SignaturePad, ZoneSketch } from '@/wm/draw';
import { useLoc } from '@/wm/format';
import { LivePlayer } from '@/wm/media';
import { Screen } from '@/wm/Screen';

const MAX_PHOTOS = 12;
type ConnOption = 'connector' | 'port_forward' | 'fibre_direct';
const PURPOSES: ChecklistItem['purpose'][] = ['entry', 'counter_overhead', 'counter', 'safe', 'gate', 'dock', 'general'];
const HOST = /^(?=.{1,253}$)([A-Za-z0-9-]{1,63}\.)*[A-Za-z0-9-]{1,63}$/;

function CardIcon({ as }: { as: LucideIcon }) {
  const { c } = useTheme();
  return <Icon as={as} size={18} color={c.primary} />;
}

/** Loads the job for a field screen and renders skeleton / error until it is there. */
function useJobScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobId = id ?? '';
  const q = useJob(jobId);
  const [p, update] = useJobProgress(jobId);
  const markStep = (s: StepKey, v = true) => update((cur) => ({ steps: { ...cur.steps, [s]: v } }));
  return { jobId, q, job: q.data, p, update, markStep };
}

function JobGate({ title, testID, q, children }: { title: string; testID: string; q: ReturnType<typeof useJob>; children: (job: Job) => ReactNode }) {
  if (!q.data) {
    return (
      <Screen title={title} back testID={testID}>
        {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <CardSkeleton h={220} />}
      </Screen>
    );
  }
  return <>{children(q.data)}</>;
}

function DoneFooter({ label, done, onPress, disabled, testID }: { label: string; done: boolean; onPress: () => void; disabled?: boolean; testID?: string }) {
  const { t } = useTranslation();
  return <Button label={done ? t('tech.stepDone') : label} icon={done ? I.CircleCheck : I.Check} variant={done ? 'secondary' : 'primary'} full size="lg" disabled={disabled} onPress={onPress} testID={testID ?? 'step-done'} />;
}

/* ------------------------------------------------------------------ survey */

export function SurveyScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const online = useIsOnline();
  const toast = useToast();
  const { jobId, q, markStep } = useJobScreen();
  const [brand, setBrand] = useState<DvrBrand>('xmeye');
  const [model, setModel] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('554');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [channels, setChannels] = useState('8');
  const [conn, setConn] = useState<ConnOption>('connector');
  const [isp, setIsp] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [cams, setCams] = useState<ChecklistItem[]>([]);
  const [connectorInstalled, setConnectorInstalled] = useState(false);
  const [notes, setNotes] = useState('');
  const [testResult, setTestResult] = useState<DvrTestResult | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [permError, setPermError] = useState<string | null>(null);
  const [p] = useJobProgress(jobId);

  const dvrTest = useMutation({
    mutationFn: () => getApi().dvrTest({ site_id: q.data!.site_id, brand, host: host.trim(), port: Number(port), username, password, channel: 1 }),
    onSuccess: (r) => {
      setTestResult(r);
      if (r.ok && r.channels_detected) setChannels(String(r.channels_detected));
    },
  });
  const submit = useMutation({
    mutationFn: async () => {
      const item = await getQueue().enqueue({
        survey: {
          job_id: jobId,
          site_id: q.data!.site_id,
          dvr: { brand, model: model.trim(), host: host.trim(), port: Number(port), username: username.trim(), channels: Number(channels), connection_option: conn, dvr_test_ok: testResult ? testResult.ok : null },
          network: { upload_mbps: p.uploadMbps, ...(isp.trim() ? { isp: isp.trim() } : {}) },
          cameras: cams,
          connector_installed: connectorInstalled,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          captured_at: new Date().toISOString(),
        },
        photoUris: photos,
        ...(password ? { dvrPassword: password } : {}),
      });
      void getQueue().process();
      return item;
    },
    // Local operation (offline queue): must run even when the device is offline.
    networkMode: 'always',
    onSuccess: () => {
      markStep('survey');
      toast.show({ message: online ? t('survey.submitted') : t('survey.savedOffline'), tone: 'success' });
      router.back();
    },
  });

  const addPhoto = async (fromCamera: boolean) => {
    setPermError(null);
    const perm = fromCamera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setPermError(t(fromCamera ? 'permissions.cameraDenied' : 'permissions.photosDenied'));
      return;
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.6, exif: false, allowsMultipleSelection: !fromCamera, selectionLimit: MAX_PHOTOS - photos.length };
    const res = fromCamera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (!res.canceled) setPhotos((cur) => [...cur, ...res.assets.map((a) => a.uri)].slice(0, MAX_PHOTOS));
  };

  const validate = (): string[] => {
    const e: string[] = [];
    if (!model.trim()) e.push(t('survey.errors.model'));
    if (!HOST.test(host.trim())) e.push(t('survey.errors.host'));
    const pn = Number(port);
    if (!Number.isInteger(pn) || pn < 1 || pn > 65535) e.push(t('survey.errors.port'));
    const ch = Number(channels);
    if (!Number.isInteger(ch) || ch < 1 || ch > 256) e.push(t('survey.errors.channels'));
    if (cams.length === 0) e.push(t('survey.errors.cameras'));
    if (photos.length === 0) e.push(t('survey.errors.photos'));
    return e;
  };
  const setCam = (idx: number, patch: Partial<ChecklistItem>) => setCams((cs) => cs.map((x, j) => (j === idx ? { ...x, ...patch } : x)));

  return (
    <JobGate title={t('survey.title')} testID="survey-form" q={q}>
      {(job) => (
        <Screen
          title={t('survey.title')}
          subtitle={job.site_name}
          back
          testID="survey-form"
          footer={
            <Button
              label={online ? t('survey.submit') : t('survey.submitOffline')}
              icon={online ? I.Upload : I.CloudUpload}
              variant="primary"
              full
              size="lg"
              loading={submit.isPending}
              onPress={() => {
                const e = validate();
                setErrors(e);
                if (e.length === 0) submit.mutate();
              }}
              testID="submit-survey"
            />
          }
        >
          {!online ? <Banner inline tone="warning" icon={I.WifiOff} title={t('survey.offlineNote')} /> : null}
          <Card title={t('survey.dvr')} icon={<CardIcon as={I.HardDrive} />}>
            <View style={{ gap: 12 }}>
              <ChipRow>
                {DVR_BRANDS.map((b) => <Chip key={b} label={t(`survey.brand.${b}`)} selected={brand === b} onPress={() => setBrand(b)} testID={`brand-${b}`} />)}
              </ChipRow>
              <TextField label={t('survey.model')} value={model} onChangeText={setModel} maxLength={80} testID="dvr-model" />
              <TextField label={t('survey.host')} value={host} onChangeText={setHost} autoCapitalize="none" autoCorrect={false} maxLength={253} testID="dvr-host" />
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}><TextField label={t('survey.port')} value={port} onChangeText={setPort} keyboardType="number-pad" maxLength={5} /></View>
                <View style={{ flex: 1 }}><TextField label={t('survey.channels')} value={channels} onChangeText={setChannels} keyboardType="number-pad" maxLength={3} /></View>
              </View>
              <TextField label={t('survey.username')} value={username} onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} maxLength={64} />
              <TextField label={t('survey.password')} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" maxLength={64} hint={t('survey.passwordNote')} />
              <Button label={t('survey.testDvr')} icon={I.Activity} variant="secondary" loading={dvrTest.isPending} disabled={!online || !HOST.test(host.trim())} onPress={() => dvrTest.mutate()} testID="dvr-test" />
              {testResult ? (
                <Banner
                  inline
                  tone={testResult.ok ? 'success' : 'danger'}
                  icon={testResult.ok ? I.CircleCheck : I.CircleX}
                  title={testResult.ok ? t('survey.dvrOk', { channels: testResult.channels_detected ?? '?', latency: testResult.latency_ms ?? '?', codec: testResult.codec ?? '' }) : t(`survey.dvrError.${testResult.error_code ?? 'other'}`)}
                  testID="dvr-test-result"
                />
              ) : null}
              {dvrTest.isError ? <Text variant="caption" tone="danger" accessibilityRole="alert">{t('survey.dvrTestFailed')}</Text> : null}
            </View>
          </Card>

          <Card title={t('survey.connection')} icon={<CardIcon as={I.Router} />}>
            <View style={{ gap: 10 }}>
              <ChipRow>
                {(['connector', 'port_forward', 'fibre_direct'] as ConnOption[]).map((o) => <Chip key={o} label={t(`survey.conn.${o}`)} selected={conn === o} onPress={() => setConn(o)} />)}
              </ChipRow>
              {conn === 'port_forward' ? <Banner inline tone="warning" icon={I.TriangleAlert} title={t('survey.portForwardWarning')} /> : null}
              <SwitchRow title={t('survey.connectorInstalled')} value={connectorInstalled} onValueChange={setConnectorInstalled} />
              <Button label={t('survey.connectorSteps')} variant="ghost" iconRight={I.ChevronRight} onPress={() => router.push(`/connector/${jobId}`)} />
            </View>
          </Card>

          <Card title={t('survey.network')} icon={<CardIcon as={I.Gauge} />}>
            <View style={{ gap: 10 }}>
              <TextField label={t('survey.isp')} value={isp} onChangeText={setIsp} maxLength={80} />
              {p.uploadMbps !== null ? (
                <Text variant="body" tone={p.uploadMbps >= requiredMbps(Math.max(1, cams.length || Number(channels) || 1)) ? 'success' : 'danger'}>
                  {t('survey.speedResult', { mbps: p.uploadMbps, need: requiredMbps(Math.max(1, cams.length || Number(channels) || 1)) })}
                </Text>
              ) : null}
              <Button label={t('survey.runSpeedTest')} icon={I.Gauge} variant="secondary" onPress={() => router.push(`/bandwidth/${jobId}`)} testID="speed-test" />
            </View>
          </Card>

          <Card title={t('survey.photos', { count: photos.length, max: MAX_PHOTOS })} icon={<CardIcon as={I.Camera} />}>
            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><Button label={t('survey.takePhoto')} icon={I.Camera} variant="secondary" full onPress={() => void addPhoto(true)} disabled={photos.length >= MAX_PHOTOS} /></View>
                <View style={{ flex: 1 }}><Button label={t('survey.pickPhoto')} icon={I.ImageIcon} variant="secondary" full onPress={() => void addPhoto(false)} disabled={photos.length >= MAX_PHOTOS} /></View>
              </View>
              {permError ? <Text variant="caption" tone="danger" accessibilityRole="alert">{permError}</Text> : null}
              {photos.length ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {photos.map((uri, i) => (
                    <Pressable key={uri} onLongPress={() => setPhotos((cur) => cur.filter((x) => x !== uri))} accessibilityRole="image" accessibilityLabel={t('survey.photoN', { n: i + 1 })} accessibilityHint={t('survey.photoRemoveHint')}>
                      <Image source={{ uri }} style={{ width: 76, height: 76, borderRadius: radius.md, backgroundColor: c.surface2 }} />
                    </Pressable>
                  ))}
                </View>
              ) : (
                <Text variant="caption" tone="faint">{t('survey.photosHint')}</Text>
              )}
            </View>
          </Card>

          <Card title={t('survey.checklist')} icon={<CardIcon as={I.ListChecks} />} right={<Button label={t('guide.short')} variant="ghost" size="sm" onPress={() => router.push('/guide')} />}>
            <View style={{ gap: 12 }}>
              {cams.map((cam, idx) => (
                <View key={idx} style={{ gap: 8, padding: 12, borderRadius: radius.md, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface2 }}>
                  <TextField label={t('survey.cameraLabel', { n: idx + 1 })} value={cam.camera_label} onChangeText={(v) => setCam(idx, { camera_label: v })} maxLength={60} />
                  <ChipRow>
                    {PURPOSES.map((pp) => <Chip key={pp} label={t(`survey.purpose.${pp}`)} selected={cam.purpose === pp} onPress={() => setCam(idx, { purpose: pp })} />)}
                  </ChipRow>
                  {(['focus_ok', 'angle_ok', 'ir_ok'] as const).map((k) => (
                    <SwitchRow key={k} title={t(`survey.check.${k}`)} value={cam[k]} onValueChange={(v) => setCam(idx, { [k]: v })} />
                  ))}
                  <Button label={t('common.remove')} variant="ghost" size="sm" icon={I.X} onPress={() => setCams((cs) => cs.filter((_, j) => j !== idx))} />
                </View>
              ))}
              <Button
                label={t('survey.addCamera')}
                icon={I.Plus}
                variant="secondary"
                onPress={() => setCams((cs) => [...cs, { camera_label: t('survey.cameraDefault', { n: cs.length + 1 }), channel: cs.length + 1, purpose: 'general', focus_ok: false, angle_ok: false, ir_ok: false }])}
                testID="add-camera"
              />
            </View>
          </Card>

          <TextField label={t('survey.notes')} value={notes} onChangeText={setNotes} multiline maxLength={2000} />
          {errors.length ? (
            <View accessibilityRole="alert" style={{ gap: 4 }} testID="survey-errors">
              {errors.map((e) => <Text key={e} variant="caption" tone="danger">{`• ${e}`}</Text>)}
            </View>
          ) : null}
        </Screen>
      )}
    </JobGate>
  );
}

/* ------------------------------------------------------------------ bandwidth */

export function BandwidthScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const online = useIsOnline();
  const { q, p, update, markStep } = useJobScreen();
  const speed = useMutation({ mutationFn: () => measureUploadMbps(getApi()), onSuccess: (mbps) => update(() => ({ uploadMbps: mbps })) });
  return (
    <JobGate title={t('bandwidth.title')} testID="bandwidth" q={q}>
      {(job) => {
        const cams = job.cameras_planned ?? 4;
        const need = requiredMbps(cams);
        const mbps = p.uploadMbps;
        const ok = mbps !== null && mbps >= need;
        const ratio = mbps === null ? 0 : Math.min(1, mbps / Math.max(need * 2, 1));
        return (
          <Screen title={t('bandwidth.title')} subtitle={job.site_name} back testID="bandwidth" footer={<DoneFooter label={t('tech.markDone')} done={!!p.steps.bandwidth} disabled={mbps === null} onPress={() => { markStep('bandwidth'); router.back(); }} />}>
            {!online ? <Banner inline tone="warning" icon={I.WifiOff} title={t('bandwidth.offline')} /> : null}
            <Card>
              <View style={{ alignItems: 'center', gap: 6, paddingVertical: 8 }}>
                <Text variant="eyebrow" tone="faint">{t('bandwidth.upload')}</Text>
                <Text variant="display" tone={mbps === null ? 'muted' : ok ? 'success' : 'danger'} testID="mbps" accessibilityLiveRegion="polite">{mbps === null ? '—' : `${mbps}`}</Text>
                <Text variant="caption" tone="muted">Mbps</Text>
              </View>
              <ProgressBar value={ratio} color={ok ? c.success : c.destructive} />
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
                <Text variant="caption" tone="faint">0</Text>
                <Text variant="caption" tone="faint">{t('bandwidth.need', { need, count: cams })}</Text>
              </View>
            </Card>
            <Button label={speed.isPending ? t('bandwidth.running') : mbps === null ? t('bandwidth.run') : t('bandwidth.rerun')} icon={I.Gauge} variant="primary" full loading={speed.isPending} disabled={!online} onPress={() => speed.mutate()} testID="run-speed" />
            {speed.isError ? <ErrorState error={speed.error} onRetry={() => speed.mutate()} /> : null}
            {mbps !== null ? (
              <Banner
                inline
                tone={ok ? 'success' : 'warning'}
                icon={ok ? I.CircleCheck : I.TriangleAlert}
                title={ok ? t('bandwidth.ok') : t('bandwidth.low')}
                body={ok ? t('bandwidth.okBody', { count: cams }) : t('bandwidth.lowBody', { count: Math.max(1, Math.floor(mbps / 0.6)) })}
                testID="bandwidth-verdict"
              />
            ) : null}
            <Group title={t('bandwidth.tips')}>
              <ListRow title={t('bandwidth.tip1')} icon={I.Router} />
              <ListRow title={t('bandwidth.tip2')} icon={I.Layers} />
              <ListRow title={t('bandwidth.tip3')} icon={I.Clock} />
            </Group>
          </Screen>
        );
      }}
    </JobGate>
  );
}

/* ------------------------------------------------------------------ install checklist */

export const INSTALL_ITEMS = ['mount', 'cable', 'power', 'poe', 'connector', 'dvr_time', 'retention', 'labels', 'handover', 'cleanup'] as const;

export function InstallChecklistScreen() {
  const { t } = useTranslation();
  const { q, p, update, markStep } = useJobScreen();
  const done = INSTALL_ITEMS.filter((k) => p.checklist[k]).length;
  return (
    <JobGate title={t('install.title')} testID="install" q={q}>
      {(job) => (
        <Screen
          title={t('install.title')}
          subtitle={job.site_name}
          back
          testID="install"
          footer={<DoneFooter label={t('install.complete', { done, total: INSTALL_ITEMS.length })} done={!!p.steps.install} disabled={done < INSTALL_ITEMS.length} onPress={() => { markStep('install'); router.back(); }} />}
        >
          <View style={{ gap: 4 }}>
            <ProgressBar value={done / INSTALL_ITEMS.length} />
            <Text variant="caption" tone="muted">{t('tech.steps', { done, total: INSTALL_ITEMS.length })}</Text>
          </View>
          <Group>
            {INSTALL_ITEMS.map((k) => (
              <SwitchRow key={k} title={t(`install.item.${k}`)} subtitle={t(`install.hint.${k}`)} value={!!p.checklist[k]} onValueChange={(v) => update((cur) => ({ checklist: { ...cur.checklist, [k]: v } }))} testID={`check-${k}`} />
            ))}
          </Group>
        </Screen>
      )}
    </JobGate>
  );
}

/* ------------------------------------------------------------------ commissioning */

const RESULT_TONE = { pass: 'success', warn: 'warning', fail: 'danger' } as const;

export function CommissionListScreen() {
  const { t } = useTranslation();
  const { jobId, q, p, markStep } = useJobScreen();
  const cams = useCameras(q.data?.site_id);
  return (
    <JobGate title={t('commission.title')} testID="commission" q={q}>
      {(job) => {
        const list = cams.data?.items ?? [];
        const scored = list.filter((cam) => p.scores[cam.camera_id]).length;
        const blocking = list.some((cam) => p.scores[cam.camera_id] === 'fail');
        return (
          <Screen
            title={t('commission.title')}
            subtitle={job.site_name}
            back
            testID="commission"
            footer={<DoneFooter label={t('commission.finish', { done: scored, total: list.length })} done={!!p.steps.commission} disabled={!list.length || scored < list.length || blocking} onPress={() => { markStep('commission'); router.back(); }} />}
          >
            <Text variant="body" tone="muted">{t('commission.intro')}</Text>
            {blocking ? <Banner inline tone="danger" icon={I.OctagonAlert} title={t('commission.blocking')} /> : null}
            {cams.isPending ? <CardSkeleton /> : cams.error ? <ErrorState error={cams.error} onRetry={() => void cams.refetch()} /> : list.length === 0 ? (
              <EmptyState icon={I.Video} title={t('commission.noCameras')} body={t('commission.noCamerasBody')} />
            ) : (
              <Group>
                {list.map((cam) => {
                  const r = p.scores[cam.camera_id];
                  return (
                    <ListRow
                      key={cam.camera_id}
                      title={cam.name}
                      subtitle={`${t(`cameraStatus.${cam.status}`)}${cam.channel ? ` · CH ${cam.channel}` : ''}${p.zones[cam.camera_id]?.length ? ` · ${t('commission.zoneSet')}` : ''}`}
                      icon={I.Video}
                      right={r ? <Badge label={t(`placement.${r}`)} tone={RESULT_TONE[r]} /> : <Badge label={t('commission.todo')} />}
                      onPress={() => router.push(`/commission/${jobId}/${cam.camera_id}`)}
                      testID={`commission-${cam.camera_id}`}
                    />
                  );
                })}
              </Group>
            )}
          </Screen>
        );
      }}
    </JobGate>
  );
}

export function CommissionCameraScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const online = useIsOnline();
  const { cameraId } = useLocalSearchParams<{ cameraId: string }>();
  const { q, p, update } = useJobScreen();
  const cams = useCameras(q.data?.site_id);
  const cam = cams.data?.items.find((x) => x.camera_id === cameraId);
  const [score, setScore] = useState<PlacementScore | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [streamOk, setStreamOk] = useState<boolean | null>(null);
  const pack = q.data?.vertical === 'logistics' ? 'logistics' : 'jewellery';
  const scoreM = useMutation({
    mutationFn: (override?: string) => getApi().scorePlacement({ camera_id: cameraId ?? '', pack, ...(override ? { override_reason: override } : {}) }),
    onSuccess: (r) => {
      setScore(r);
      update((cur) => ({ scores: { ...cur.scores, [cameraId ?? '']: r.override ? 'warn' : r.result } }));
    },
  });
  const zone = p.zones[cameraId ?? ''] ?? [];
  return (
    <JobGate title={t('commission.camera')} testID="commission-camera" q={q}>
      {(job) => (
        <Screen title={cam?.name ?? t('commission.camera')} subtitle={job.site_name} back testID="commission-camera">
          {!cam ? (
            cams.isPending ? <CardSkeleton h={200} /> : <ErrorState error={cams.error ?? new Error('not_found')} onRetry={() => void cams.refetch()} />
          ) : (
            <>
              <Text variant="eyebrow" tone="faint">{t('commission.s1')}</Text>
              <LivePlayer camera={cam} siteName={job.site_name} testID="commission-live" />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><Button label={t('commission.streamOk')} icon={I.Check} variant={streamOk === true ? 'primary' : 'secondary'} full onPress={() => setStreamOk(true)} testID="stream-ok" /></View>
                <View style={{ flex: 1 }}><Button label={t('commission.streamBad')} icon={I.X} variant={streamOk === false ? 'destructive' : 'secondary'} full onPress={() => setStreamOk(false)} /></View>
              </View>
              {streamOk === false ? <Banner inline tone="warning" icon={I.Wrench} title={t('commission.streamBadHint')} /> : null}

              <Text variant="eyebrow" tone="faint">{t('commission.s2')}</Text>
              <Text variant="caption" tone="muted">{t('commission.zoneHint')}</Text>
              <ZoneSketch kind={cam.kind} seed={cam.camera_id} points={zone} onChange={(pts) => update((cur) => ({ zones: { ...cur.zones, [cam.camera_id]: pts } }))} />

              <Text variant="eyebrow" tone="faint">{t('commission.s3')}</Text>
              <Card>
                <View style={{ gap: 10 }}>
                  <Text variant="body" tone="muted">{t('commission.scoreIntro', { pack: t(`commission.pack.${pack}`) })}</Text>
                  <Button label={score ? t('commission.rescore') : t('commission.score')} icon={I.ScanSearch} variant="primary" full loading={scoreM.isPending} disabled={!online || zone.length < 3} onPress={() => scoreM.mutate(undefined)} testID="score" />
                  {zone.length < 3 ? <Text variant="caption" tone="faint">{t('commission.needZone')}</Text> : null}
                  {!online ? <Text variant="caption" tone="warning">{t('commission.offline')}</Text> : null}
                  {scoreM.isError ? <ErrorState error={scoreM.error} onRetry={() => scoreM.mutate(undefined)} /> : null}
                  {score ? (
                    <View style={{ gap: 8 }} testID="placement-result" accessibilityLiveRegion="polite">
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Icon as={score.result === 'pass' ? I.CircleCheck : score.result === 'warn' ? I.TriangleAlert : I.OctagonAlert} size={22} color={score.result === 'pass' ? c.success : score.result === 'warn' ? c.warning : c.destructive} />
                        <Text variant="h3">{t(`placement.${score.result}`)}</Text>
                        {score.override ? <Badge label={t('commission.overridden')} tone="gold" /> : null}
                      </View>
                      {score.reasons.map((r: PlacementScore['reasons'][number], i: number) => <Text key={i} variant="body">{`• ${loc(r)}`}</Text>)}
                      {score.result === 'fail' && !score.override ? (
                        <View style={{ gap: 8, marginTop: 4 }}>
                          <TextField label={t('commission.overrideReason')} value={overrideReason} onChangeText={setOverrideReason} maxLength={300} hint={t('commission.overrideHint')} testID="override-reason" />
                          <Button label={t('commission.override')} variant="dangerOutline" disabled={overrideReason.trim().length < 10} onPress={() => scoreM.mutate(overrideReason.trim())} testID="override" />
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </Card>
              <Button label={t('common.done')} variant="secondary" full onPress={() => router.back()} />
            </>
          )}
        </Screen>
      )}
    </JobGate>
  );
}

/* ------------------------------------------------------------------ recorder check */

export function RecorderCheckScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const { q, p, markStep } = useJobScreen();
  const recs = useRecorders(q.data?.site_id);
  const rec = recs.data?.items[0];
  const h = useRecorderHealth(rec?.recorder_id);
  return (
    <JobGate title={t('recorder.check')} testID="recorder-check" q={q}>
      {(job) => (
        <Screen
          title={t('recorder.check')}
          subtitle={job.site_name}
          back
          testID="recorder-check"
          onRefresh={() => void h.refetch()}
          refreshing={h.isRefetching}
          footer={<DoneFooter label={t('recorder.markChecked')} done={!!p.steps.recorder} disabled={!h.data} onPress={() => { markStep('recorder'); router.back(); }} />}
        >
          {recs.isPending || (rec && h.isPending) ? <CardSkeleton h={180} /> : recs.error || h.error ? (
            <ErrorState error={recs.error ?? h.error} onRetry={() => { void recs.refetch(); void h.refetch(); }} />
          ) : !rec || !h.data ? (
            <EmptyState icon={I.HardDrive} title={t('recorder.none')} body={t('recorder.noneBody')} />
          ) : (
            <>
              <Card title={rec.name} subtitle={[rec.vendor, rec.model, rec.host].filter(Boolean).join(' · ')} icon={<CardIcon as={I.HardDrive} />} right={<Badge label={t(`recorder.health.${h.data.status}`)} tone={h.data.status === 'ok' ? 'success' : h.data.status === 'warning' ? 'warning' : h.data.status === 'critical' ? 'danger' : 'neutral'} />}>
                <View style={{ gap: 6 }}>
                  <Text variant="caption" tone="muted">{h.data.checked_at ? t('recorder.checkedAt', { when: formatRelative(h.data.checked_at, t) }) : ''}</Text>
                  <Text variant="body" tone={Math.abs(h.data.clock_drift_s ?? 0) > 30 ? 'warning' : 'default'}>{t('recorder.drift', { s: h.data.clock_drift_s ?? 0 })}</Text>
                </View>
              </Card>
              {h.data.issues.map((iss, i) => (
                <Banner key={i} inline tone={iss.severity === 'critical' || iss.severity === 'high' ? 'danger' : 'warning'} icon={I.TriangleAlert} title={t(`recorder.issue.${iss.code}`)} body={loc(iss.fix)} />
              ))}
              <Group title={t('recorder.disks')}>
                {h.data.hdds.map((d) => (
                  <View key={d.slot} style={{ padding: 12, gap: 6 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text variant="label">{t('recorder.slot', { n: d.slot })}</Text>
                      <Badge label={t(`recorder.hdd.${d.status}`)} tone={d.status === 'ok' ? 'success' : 'danger'} />
                    </View>
                    <ProgressBar value={d.capacity_gb ? 1 - d.free_gb / d.capacity_gb : 0} color={d.status === 'ok' ? c.primary : c.destructive} />
                    <Text variant="caption" tone="muted">{t('recorder.free', { free: Math.round(d.free_gb), total: Math.round(d.capacity_gb) })}</Text>
                  </View>
                ))}
              </Group>
              <Group title={t('recorder.channels', { count: h.data.channels.length })}>
                {h.data.channels.map((ch) => (
                  <ListRow key={ch.channel} title={`CH ${ch.channel}`} subtitle={ch.coverage_pct_24h != null ? t('recorder.coveragePct', { pct: Math.round(ch.coverage_pct_24h) }) : undefined} icon={ch.recording ? I.CircleCheck : I.CircleX} iconColor={ch.recording ? c.success : c.destructive} right={<Badge label={ch.recording ? t('recorder.recording') : t('recorder.notRecording')} tone={ch.recording ? 'success' : 'danger'} />} />
                ))}
              </Group>
            </>
          )}
        </Screen>
      )}
    </JobGate>
  );
}

/* ------------------------------------------------------------------ parts */

export function PartsScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { q, p, update, markStep } = useJobScreen();
  const parts = useParts();
  const total = Object.values(p.parts).reduce((a, b) => a + b, 0);
  const setQty = (sku: string, n: number) => update((cur) => ({ parts: { ...cur.parts, [sku]: Math.max(0, Math.min(99, n)) } }));
  return (
    <JobGate title={t('parts.title')} testID="parts" q={q}>
      {(job) => (
        <Screen title={t('parts.title')} subtitle={job.site_name} back testID="parts" footer={<DoneFooter label={t('parts.save', { count: total })} done={!!p.steps.parts} onPress={() => { markStep('parts'); router.back(); }} />}>
          <Text variant="body" tone="muted">{t('parts.intro')}</Text>
          {parts.isPending ? <CardSkeleton h={240} /> : parts.error ? <ErrorState error={parts.error} onRetry={() => void parts.refetch()} /> : (
            <Group>
              {(parts.data?.items ?? []).map((part) => {
                const n = p.parts[part.sku] ?? 0;
                return (
                  <View key={part.sku} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, minHeight: 56 }}>
                    <View style={{ flex: 1 }}>
                      <Text variant="label">{part.name}</Text>
                      <Text variant="caption" tone="faint">{`${part.sku} · ${part.unit}`}</Text>
                    </View>
                    <Stepper value={n} label={part.name} onChange={(v) => setQty(part.sku, v)} testID={`qty-${part.sku}`} color={c.primary} />
                  </View>
                );
              })}
            </Group>
          )}
        </Screen>
      )}
    </JobGate>
  );
}

function Stepper({ value, onChange, label, testID, color }: { value: number; onChange: (n: number) => void; label: string; testID?: string; color: string }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const btn = (icon: typeof I.Plus, d: number, a11y: string) => (
    <Pressable onPress={() => onChange(value + d)} accessibilityRole="button" accessibilityLabel={a11y} hitSlop={6} style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.border, backgroundColor: c.surface2 }}>
      <Icon as={icon} size={16} color={color} />
    </Pressable>
  );
  return (
    <View
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ now: value, min: 0, max: 99 }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => onChange(value + (e.nativeEvent.actionName === 'increment' ? 1 : -1))}
      testID={testID}
    >
      {btn(I.ChevronDown, -1, t('parts.less', { name: label }))}
      <Text variant="h3" style={{ minWidth: 24, textAlign: 'center' }}>{String(value)}</Text>
      {btn(I.Plus, 1, t('parts.more', { name: label }))}
    </View>
  );
}

/* ------------------------------------------------------------------ signature */

export function SignatureScreen() {
  const { t } = useTranslation();
  const toast = useToast();
  const online = useIsOnline();
  const { jobId, q, p, update } = useJobScreen();
  const [svg, setSvg] = useState<string | null>(p.signature);
  const [nameEdit, setName] = useState<string | null>(null);
  const name = nameEdit ?? (p.signedBy || q.data?.contact_name || '');
  const parts = useParts();
  const used = useMemo(() => Object.entries(p.parts).filter(([, n]) => n > 0), [p.parts]);
  const done = p.completion === 'done';
  const submit = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      update(() => ({ signature: svg, signedBy: name.trim(), completion: 'pending' }));
      if (!online) return false;
      return sendCompletion(jobId, { ...p, signature: svg, signedBy: name.trim() });
    },
    onSuccess: (sent) => {
      toast.show({ message: sent ? t('signature.sent') : t('signature.savedOffline'), tone: sent ? 'success' : 'warning' });
      router.back();
    },
  });
  return (
    <JobGate title={t('signature.title')} testID="signature" q={q}>
      {(job) => {
        const steps = Object.entries(p.steps).filter(([k, v]) => v && k !== 'signature');
        return (
          <Screen
            title={t('signature.title')}
            subtitle={job.site_name}
            back
            testID="signature"
            footer={
              done ? (
                <DoneFooter label="" done onPress={() => router.back()} />
              ) : (
                <Button label={online ? t('signature.submit') : t('signature.submitOffline')} icon={online ? I.Send : I.CloudUpload} variant="primary" full size="lg" loading={submit.isPending} disabled={!svg || name.trim().length < 2} onPress={() => submit.mutate()} testID="submit-signature" />
              )
            }
          >
            {p.completion === 'pending' ? <Banner inline tone="warning" icon={I.CloudUpload} title={t('tech.completionPending')} body={t('tech.completionPendingBody')} /> : null}
            <Card title={t('signature.summary')} icon={<CardIcon as={I.ListChecks} />}>
              <View style={{ gap: 4 }}>
                {steps.length ? steps.map(([k]) => <Text key={k} variant="body">{`✓ ${t(`tech.step.${k}.title`)}`}</Text>) : <Text variant="body" tone="muted">{t('signature.noSteps')}</Text>}
                {used.length ? (
                  <Text variant="caption" tone="muted" style={{ marginTop: 6 }}>
                    {t('signature.parts', { list: used.map(([sku, n]) => `${parts.data?.items.find((x) => x.sku === sku)?.name ?? sku} × ${n}`).join(', ') })}
                  </Text>
                ) : null}
              </View>
            </Card>
            <Text variant="body" tone="muted">{t('signature.declaration', { site: job.site_name })}</Text>
            <TextField label={t('signature.name')} value={name} onChangeText={setName} maxLength={80} testID="signed-by" />
            {done ? <Banner inline tone="success" icon={I.CircleCheck} title={t('tech.completed')} /> : <SignaturePad onChange={setSvg} />}
          </Screen>
        );
      }}
    </JobGate>
  );
}

/* ------------------------------------------------------------------ connector */

const CONNECTOR_STEPS = 8;

export function ConnectorScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useQuery({ queryKey: ['connector', id], queryFn: () => getApi().connectorProvisioning(id ?? ''), refetchInterval: 15_000, gcTime: 0 });
  const [done, setDone] = useState<Record<number, boolean>>({});
  return (
    <Screen title={t('connector.title')} back testID="connector" onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      {q.isPending ? <CardSkeleton /> : null}
      {q.isError && !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.data ? (
        <Card tone={q.data.status === 'online' ? 'primary' : 'default'}>
          <Text variant="eyebrow" tone="faint">{t('connector.code')}</Text>
          <Text variant="display" selectable testID="enrollment-code" style={{ letterSpacing: 4 }}>{q.data.enrollment_code}</Text>
          <Text variant="caption" tone="muted">{t('connector.expires', { at: formatIst(q.data.enrollment_expires_at) })}</Text>
          {q.data.device_model_hint ? <Text variant="body">{t('connector.device', { model: q.data.device_model_hint })}</Text> : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }} accessibilityLiveRegion="polite">
            <Icon as={q.data.status === 'online' ? I.CircleCheck : I.Loader} size={18} color={q.data.status === 'online' ? c.success : c.warning} />
            <Text variant="label" tone={q.data.status === 'online' ? 'success' : 'warning'}>{t(`connector.status.${q.data.status}`)}</Text>
          </View>
          <Text variant="caption" tone="faint" style={{ marginTop: 6 }}>{t('connector.noKeys')}</Text>
        </Card>
      ) : null}
      <Group>
        {Array.from({ length: CONNECTOR_STEPS }, (_, i) => (
          <Pressable key={i} onPress={() => setDone((d) => ({ ...d, [i]: !d[i] }))} accessibilityRole="checkbox" accessibilityState={{ checked: !!done[i] }} style={{ flexDirection: 'row', gap: 10, padding: 12, minHeight: 48 }}>
            <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: done[i] ? c.successBg : c.surface2, borderWidth: 1, borderColor: done[i] ? c.success : c.border }}>
              {done[i] ? <Icon as={I.Check} size={14} color={c.success} /> : <Text variant="caption" tone="muted">{String(i + 1)}</Text>}
            </View>
            <Text variant="body" style={{ flex: 1 }} tone={done[i] ? 'muted' : 'default'}>{t(`connector.step${i + 1}`)}</Text>
          </Pressable>
        ))}
      </Group>
    </Screen>
  );
}

/* ------------------------------------------------------------------ guide */

const GUIDE = ['counter', 'entry', 'safe', 'gate', 'general'] as const;
const GUIDE_ICON = { counter: I.Store, entry: I.ArrowRight, safe: I.Lock, gate: I.Navigation, general: I.Video };

export function GuideScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const [open, setOpen] = useState<string>('counter');
  return (
    <Screen title={t('guide.title')} back testID="guide">
      <Segmented value={open} onChange={setOpen} options={GUIDE.slice(0, 3).map((g) => ({ value: g, label: t(`guide.${g}.title`) }))} />
      <ChipRow>
        {GUIDE.slice(3).map((g) => <Chip key={g} label={t(`guide.${g}.title`)} selected={open === g} onPress={() => setOpen(g)} />)}
      </ChipRow>
      {GUIDE.filter((g) => g === open).map((g) => (
        <Card key={g} title={t(`guide.${g}.title`)} icon={<CardIcon as={GUIDE_ICON[g]} />}>
          <View style={{ gap: 10 }}>
            {[1, 2, 3, 4].map((n) => (
              <View key={n} style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
                  <Text variant="caption" tone="primary" weight="700">{String(n)}</Text>
                </View>
                <Text variant="body" style={{ flex: 1 }}>{t(`guide.${g}.p${n}`)}</Text>
              </View>
            ))}
          </View>
        </Card>
      ))}
      <Banner inline tone="info" icon={I.Info} title={t('guide.scoreNote')} />
    </Screen>
  );
}

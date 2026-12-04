/**
 * Staff face enrolment (P10). Pick a staff member, add up to five photos, send them to
 * POST /staff/{id}/face-templates and follow GET …/jobs/{job_id} until vision-worker is done.
 * Every photo the server refuses shows the reason from the single contract enum
 * (contracts/schemas/face.enrol.result.json) in English or Tamil. Photos are not kept on the
 * device after upload; enrolment needs an active face_attendance consent (the server answers 409).
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { isApiError } from '@/api/errors';
import type { FaceJob, FaceReason, StaffMember } from '@/api/types-ext';
import { api } from '@/data/queries';
import { Badge } from '@/ds/Badge';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Group, ListRow, TextField } from '@/ds/controls';
import { I } from '@/ds/icons';
import { CardSkeleton, EmptyState, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { radius } from '@/ds/tokens';
import { useWriteGuard } from '@/wm/hooks';
import { Screen } from '@/wm/Screen';

export const MAX_FACE_PHOTOS = 5;
const POLL_MS = 2000;
type Photo = { uri: string; name: string; type: string };

/** Per-photo verdicts: POST pre-check rejections first, then the worker's, keyed by upload index. */
export function mergeFaceRejections(...lists: ({ index: number; reason: FaceReason }[] | undefined)[]): Map<number, FaceReason> {
  const out = new Map<number, FaceReason>();
  for (const l of lists) for (const r of l ?? []) if (!out.has(r.index)) out.set(r.index, r.reason);
  return out;
}

/** /face lists staff; /face?staff=<id>&name=<name> is the upload step for one person. */
export function FaceEnrolmentScreen() {
  const { t } = useTranslation();
  const { staff, name } = useLocalSearchParams<{ staff?: string; name?: string }>();
  if (staff) return <FaceUpload staff={{ id: staff, full_name: name ?? null }} />;
  return <StaffPicker onPick={(s) => router.push({ pathname: '/face', params: { staff: s.id, name: s.full_name ?? '' } })} title={t('face.title')} />;
}

function StaffPicker({ onPick, title }: { onPick: (s: StaffMember) => void; title: string }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: ['staff', 'face'], queryFn: () => api().listStaff() });
  const items = useMemo(() => (list.data?.items ?? []).filter((s) => !q.trim() || (s.full_name ?? '').toLowerCase().includes(q.trim().toLowerCase())), [list.data, q]);
  return (
    <Screen title={title} back testID="face-enrol" onRefresh={() => void list.refetch()} refreshing={list.isRefetching}>
      <Text variant="body" tone="muted">{t('face.pickStaff')}</Text>
      <TextField label={t('face.search')} value={q} onChangeText={setQ} icon={I.Search} autoCorrect={false} testID="face-search" />
      {list.data === undefined ? (
        list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : <CardSkeleton h={200} />
      ) : items.length === 0 ? (
        <EmptyState icon={I.Users} title={t('face.noStaff')} />
      ) : (
        <Group>
          {items.map((s) => (
            <ListRow key={s.id} title={s.full_name ?? '—'} subtitle={[s.designation, s.employee_code].filter(Boolean).join(' · ') || undefined} icon={I.UserRound} onPress={() => onPick(s)} testID={`face-staff-${s.id}`} />
          ))}
        </Group>
      )}
    </Screen>
  );
}

function FaceUpload({ staff }: { staff: Pick<StaffMember, 'id' | 'full_name'> }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const guard = useWriteGuard('face_template:write');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [permError, setPermError] = useState<string | null>(null);
  const enrol = useMutation({ mutationFn: () => api().enrolFace(staff.id, photos) });
  const result = enrol.data;
  const job = useQuery({
    queryKey: ['face-job', staff.id, result?.job_id],
    queryFn: () => api().faceJob(staff.id, result!.job_id),
    enabled: !!result && result.status !== 'failed',
    refetchInterval: (query) => (pending(query.state.data?.status ?? 'queued') ? POLL_MS : false),
  });
  const rejected = mergeFaceRejections(result?.rejected, job.data?.rejected);
  const status: FaceJob['status'] | undefined = job.data?.status ?? result?.status;
  const done = status === 'enrolled' || status === 'failed';
  const noConsent = isApiError(enrol.error) && enrol.error.status === 409;

  const add = async (fromCamera: boolean) => {
    setPermError(null);
    const perm = fromCamera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setPermError(t(fromCamera ? 'permissions.cameraDenied' : 'permissions.photosDenied'));
      return;
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.8, exif: false, allowsMultipleSelection: !fromCamera, selectionLimit: MAX_FACE_PHOTOS - photos.length, cameraType: ImagePicker.CameraType.front };
    const res = fromCamera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (res.canceled) return;
    enrol.reset();
    setPhotos((cur) =>
      [...cur, ...res.assets.map((a, i) => ({ uri: a.uri, name: a.fileName ?? `face-${cur.length + i + 1}.jpg`, type: a.mimeType ?? 'image/jpeg' }))].slice(0, MAX_FACE_PHOTOS),
    );
  };

  return (
    <Screen
      title={t('face.title')}
      subtitle={staff.full_name ?? undefined}
      back
      testID="face-upload"
      footer={
        <Button
          label={t('face.submit')}
          icon={I.ScanSearch}
          size="lg"
          full
          disabled={!!guard || photos.length === 0 || enrol.isPending || (!!result && !done)}
          loading={enrol.isPending}
          onPress={() => enrol.mutate()}
          testID="face-submit"
        />
      }
    >
      <Text variant="body" tone="muted">{t('face.subtitle')}</Text>
      {guard ? <Banner inline tone="neutral" icon={I.Lock} title={guard} /> : null}
      {permError ? <Banner inline tone="warning" icon={I.CircleAlert} title={permError} /> : null}
      {noConsent ? <Banner inline tone="warning" icon={I.Lock} title={t('face.noConsent')} testID="face-no-consent" /> : null}
      {enrol.error && !noConsent ? <ErrorState error={enrol.error} onRetry={() => enrol.mutate()} /> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Button label={t('face.camera')} icon={I.Camera} variant="secondary" full disabled={photos.length >= MAX_FACE_PHOTOS} onPress={() => void add(true)} testID="face-camera" />
        </View>
        <View style={{ flex: 1 }}>
          <Button label={t('face.library')} icon={I.ImageIcon} variant="secondary" full disabled={photos.length >= MAX_FACE_PHOTOS} onPress={() => void add(false)} testID="face-library" />
        </View>
      </View>
      <Text variant="caption" tone="faint">{t('face.limits', { max: MAX_FACE_PHOTOS })}</Text>
      {photos.length === 0 ? <EmptyState icon={I.ImageIcon} title={t('face.noPhotos')} body={t('face.tips')} testID="face-empty" /> : null}
      {photos.map((p, i) => {
        const reason = rejected.get(i);
        const ok = done && status === 'enrolled' && !reason;
        return (
          <View key={p.uri} testID={`face-photo-${i}`} style={{ flexDirection: 'row', gap: 12, alignItems: 'center', borderWidth: 1, borderRadius: radius.lg, padding: 8, borderColor: reason ? c.destructive : ok ? c.success : c.borderSubtle }}>
            <Image source={{ uri: p.uri }} style={{ width: 56, height: 56, borderRadius: radius.md }} accessibilityLabel={t('face.photo', { n: i + 1 })} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text variant="label">{t('face.photo', { n: i + 1 })}</Text>
              {reason ? <Text variant="caption" tone="danger" testID={`face-reason-${i}`}>{t(`face.reason.${reason}`)}</Text> : ok ? <Badge label={t('face.accepted')} tone="success" icon={I.CircleCheck} /> : null}
            </View>
            {!result ? <Button label={t('face.remove')} variant="ghost" size="sm" onPress={() => setPhotos((cur) => cur.filter((_, j) => j !== i))} /> : null}
          </View>
        );
      })}
      {result ? (
        <Card title={t('face.statusTitle')} testID="face-status">
          <Text variant="body" testID="face-job-status">{t(`face.job.${status ?? 'queued'}`)}</Text>
          <Text variant="caption" tone="muted">{t('face.counts', { accepted: job.data ? job.data.templates : result.accepted, rejected: rejected.size })}</Text>
          {job.data?.error ? <Text variant="caption" tone="danger" testID="face-job-error">{t(`face.jobError.${job.data.error}`)}</Text> : null}
          {done ? <Button label={t('face.again')} variant="secondary" full onPress={() => { enrol.reset(); setPhotos([]); }} /> : null}
        </Card>
      ) : null}
    </Screen>
  );
}

const pending = (s: FaceJob['status']) => s === 'queued' || s === 'processing';

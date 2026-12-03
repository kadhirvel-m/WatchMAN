/**
 * Clip library + evidence packs, clip detail (player, fingerprint, retention, share/export),
 * new evidence pack (modal) and time-limited live shares (modal, revocable).
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Share, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { Clip } from '@/api/types-ext';
import { api, qk, useActiveSite, useAlert, useCameras, useClips, useEvidencePacks, useLiveShares } from '@/data/queries';
import { Badge } from '@/ds/Badge';
import { Banner } from '@/ds/Banner';
import { Button, IconButton } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Chip, ChipRow, Group, ListRow, Segmented, SwitchRow, TextField } from '@/ds/controls';
import { Icon, I } from '@/ds/icons';
import { haptic } from '@/ds/motion';
import { CardSkeleton, PermissionDenied } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { useToast } from '@/ds/Toast';
import { dayIst, formatIst, formatRelative, timeIst } from '@/lib/time';
import { bytes } from '@/wm/format';
import { useCan, useWriteGuard } from '@/wm/hooks';
import { ClipPlayer, SnapshotView } from '@/wm/media';
import { QueryView } from '@/wm/QueryView';
import { Screen } from '@/wm/Screen';

/* ------------------------------------------------------------------ library */

export function ClipsScreen() {
  const { camera } = useLocalSearchParams<{ camera?: string }>();
  const { t } = useTranslation();
  const { c } = useTheme();
  const [tab, setTab] = useState<'clips' | 'evidence'>('clips');
  const [held, setHeld] = useState(false);
  const clips = useClips(camera);
  const packs = useEvidencePacks();
  const cams = useCameras();
  const cam = (id?: string | null) => cams.data?.items.find((x) => x.camera_id === id);
  const canEvidence = useCan('evidence:create');

  return (
    <Screen
      title={t('clips.title')}
      back
      testID="clips"
      right={canEvidence ? <IconButton icon={I.Plus} label={t('evidence.create')} onPress={() => router.push('/evidence/new')} testID="new-evidence" /> : undefined}
      header={
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: 'clips', label: t('clips.tabClips'), icon: I.Film },
            { value: 'evidence', label: t('clips.tabEvidence'), icon: I.Archive },
          ]}
        />
      }
      onRefresh={() => void (tab === 'clips' ? clips.refetch() : packs.refetch())}
      refreshing={clips.isRefetching || packs.isRefetching}
    >
      {tab === 'clips' ? (
        <>
          <ChipRow>
            <Chip label={t('clips.all')} selected={!held} onPress={() => setHeld(false)} />
            <Chip label={t('evidence.legalHold')} icon={I.Lock} selected={held} onPress={() => setHeld(true)} />
          </ChipRow>
          <QueryView q={clips} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.Film, title: t('clips.empty'), body: t('clips.emptyBody') }}>
            {(d) => (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }} testID="clip-grid">
                {d.items
                  .filter((x) => !held || x.legal_hold)
                  .map((clip) => (
                    <View key={clip.clip_id} style={{ width: '48%', flexGrow: 1 }}>
                      <Card padded={false} onPress={() => router.push(`/clip/${clip.clip_id}`)} accessibilityLabel={`${clip.reason ?? t('clips.clip')}, ${cam(clip.camera_id)?.name ?? ''}, ${formatIst(clip.created_at)}`}>
                        <SnapshotView kind={cam(clip.camera_id)?.kind} seed={clip.clip_id} label={clip.reason ?? ''} />
                        <View style={{ padding: 10, gap: 4 }}>
                          <Text variant="label" weight="600" numberOfLines={2}>{clip.reason ?? t('clips.clip')}</Text>
                          <Text variant="caption" tone="muted" numberOfLines={1}>{`${cam(clip.camera_id)?.name ?? ''} · ${dayIst(clip.created_at)} ${timeIst(clip.created_at)}`}</Text>
                          <View style={{ flexDirection: 'row', gap: 4, flexWrap: 'wrap' }}>
                            {clip.status === 'pending' ? <Badge label={t('clips.preparing')} tone="info" icon={I.Loader} /> : <Badge label={`${clip.duration_s ?? 30}s`} />}
                            {clip.legal_hold ? <Badge label={t('evidence.hold')} tone="info" icon={I.Lock} /> : null}
                          </View>
                        </View>
                      </Card>
                    </View>
                  ))}
              </View>
            )}
          </QueryView>
        </>
      ) : (
        <QueryView q={packs} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.Archive, title: t('evidence.empty'), body: t('evidence.emptyBody'), ...(canEvidence ? { actionLabel: t('evidence.create'), onAction: () => router.push('/evidence/new') } : {}) }}>
          {(d) =>
            d.items.map((p) => (
              <Card key={p.pack_id} title={p.title ?? t('evidence.pack')} subtitle={[p.case_ref, p.created_at ? formatIst(p.created_at) : null].filter(Boolean).join(' · ')} icon={<Icon as={I.Archive} size={18} color={c.primary} />}>
                <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                  <Badge label={t(`evidence.status.${p.status ?? 'building'}`, { defaultValue: p.status ?? '' })} tone={p.status === 'sealed' ? 'success' : 'info'} icon={p.status === 'sealed' ? I.ShieldCheck : I.Loader} />
                  <Badge label={t('evidence.clips', { count: p.clip_ids?.length ?? 0 })} />
                  {p.legal_hold ? <Badge label={t('evidence.legalHold')} icon={I.Lock} tone="info" /> : null}
                </View>
                {p.manifest_sha256 ? <Text variant="mono" tone="faint" style={{ marginTop: 8 }}>SHA-256 {p.manifest_sha256.slice(0, 24)}…</Text> : null}
              </Card>
            ))
          }
        </QueryView>
      )}
    </Screen>
  );
}

/* ------------------------------------------------------------------ detail */

export function ClipDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const toast = useToast();
  const clips = useClips();
  const cams = useCameras();
  const clip = clips.data?.items.find((x) => x.clip_id === id);
  const cam = cams.data?.items.find((x) => x.camera_id === clip?.camera_id);
  const canExport = useCan('clip:export');
  if (!clip) {
    return (
      <Screen title={t('clips.clip')} back testID="clip-detail">
        <CardSkeleton h={220} />
      </Screen>
    );
  }
  const download = () => {
    haptic.confirm();
    toast.show({ message: t('clips.downloadStarted'), tone: 'success' });
  };
  return (
    <Screen title={clip.reason ?? t('clips.clip')} subtitle={cam?.name} back testID="clip-detail">
      <ClipPlayer kind={cam?.kind} seed={clip.clip_id} duration={clip.duration_s ?? 30} markers={[{ at: 10, label: t('clip.eventStart') }]} label={clip.reason ?? ''} />
      <ClipFacts clip={clip} />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Button label={t('clips.download')} icon={I.Download} variant="secondary" full disabled={!canExport} onPress={download} />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            label={t('common.share')}
            icon={I.Share2}
            variant="secondary"
            full
            disabled={!canExport}
            onPress={() => void Share.share({ message: t('clips.shareText', { what: clip.reason ?? '', time: formatIst(clip.created_at) }) }).catch(() => undefined)}
          />
        </View>
      </View>
      <Button label={t('evidence.addToPack')} icon={I.Archive} variant="primary" full disabled={!canExport} onPress={() => router.push({ pathname: '/evidence/new', params: { clip: clip.clip_id } })} />
      {!canExport ? <Text variant="caption" tone="muted">{t('states.deniedAction')}</Text> : null}
    </Screen>
  );
}

function ClipFacts({ clip }: { clip: Clip }) {
  const { t } = useTranslation();
  return (
    <Group>
      <ListRow title={t('clips.recorded')} value={formatIst(clip.from_ts ?? clip.created_at)} icon={I.Clock} />
      <ListRow title={t('clips.size')} value={clip.size_bytes ? bytes(clip.size_bytes) : '—'} icon={I.HardDrive} />
      <ListRow title={t('clips.keptUntil')} value={clip.legal_hold ? t('evidence.legalHold') : formatIst(clip.expires_at)} icon={I.Timer} />
      <ListRow title={t('clips.fingerprint')} subtitle={clip.sha256 ? `SHA-256 ${clip.sha256.slice(0, 20)}…` : '—'} icon={I.Fingerprint} />
    </Group>
  );
}

/* ------------------------------------------------------------------ new evidence pack */

export function EvidenceNewScreen() {
  const { alert: alertId, clip: clipId } = useLocalSearchParams<{ alert?: string; clip?: string }>();
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const { site } = useActiveSite();
  const alert = useAlert(alertId ?? '');
  const clips = useClips();
  const guard = useWriteGuard('evidence:create');
  const initial = clipId ?? alert.data?.clip_id ?? null;
  const [picked, setPicked] = useState<string[]>(initial ? [initial] : []);
  const [title, setTitle] = useState('');
  const [caseRef, setCaseRef] = useState('');
  const [reason, setReason] = useState<'police' | 'insurance' | 'internal'>('police');
  const [hold, setHold] = useState(true);
  const effectivePicked = picked.length ? picked : initial ? [initial] : [];
  const create = useMutation({
    mutationFn: () =>
      api().createEvidencePack({
        title: title.trim() || t('evidence.defaultTitle', { date: dayIst(new Date().toISOString()) }),
        site_id: alert.data?.site_id ?? site?.site_id ?? '',
        clip_ids: effectivePicked,
        event_ids: alert.data?.event_id ? [alert.data.event_id] : [],
        reason,
        ...(caseRef.trim() ? { case_ref: caseRef.trim() } : {}),
        legal_hold: hold,
      }),
    onSuccess: () => {
      haptic.confirm();
      void qc.invalidateQueries({ queryKey: qk.evidence });
      toast.show({ message: t('evidence.created'), tone: 'success' });
      router.back();
    },
  });
  if (guard && !alertId && !clipId && guard === t('states.deniedAction')) return <PermissionDenied />;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <Screen
      title={t('evidence.newTitle')}
      back
      testID="evidence-new"
      footer={
        <>
          {guard ? <Text variant="caption" tone="muted">{guard}</Text> : null}
          <Button label={t('evidence.build', { count: effectivePicked.length })} icon={I.Archive} variant="primary" size="lg" full disabled={!!guard || effectivePicked.length === 0} loading={create.isPending} onPress={() => create.mutate()} testID="build-pack" />
        </>
      }
    >
      <Text variant="body" tone="muted">{t('evidence.explain')}</Text>
      {create.error ? <Banner inline tone="danger" icon={I.CircleAlert} title={t('evidence.failed')} /> : null}
      <TextField label={t('evidence.titleLabel')} value={title} onChangeText={setTitle} placeholder={t('evidence.titlePlaceholder')} />
      <TextField label={t('evidence.caseRef')} hint={t('evidence.caseRefHint')} value={caseRef} onChangeText={setCaseRef} placeholder="FIR 412/2026" />
      <Text variant="label" tone="muted">{t('evidence.reason')}</Text>
      <Segmented
        value={reason}
        onChange={setReason}
        options={[
          { value: 'police', label: t('evidence.reasons.police') },
          { value: 'insurance', label: t('evidence.reasons.insurance') },
          { value: 'internal', label: t('evidence.reasons.internal') },
        ]}
      />
      <Group>
        <SwitchRow title={t('evidence.holdTitle')} subtitle={t('evidence.holdBody')} value={hold} onValueChange={setHold} icon={I.Lock} />
      </Group>
      <Text variant="eyebrow" tone="faint">{t('evidence.pickClips')}</Text>
      <Group>
        {(clips.data?.items ?? []).slice(0, 8).map((cl) => (
          <ListRow
            key={cl.clip_id}
            title={cl.reason ?? t('clips.clip')}
            subtitle={`${formatRelative(cl.created_at ?? '', t)} · ${cl.duration_s ?? 30}s`}
            icon={I.Film}
            right={<Icon as={effectivePicked.includes(cl.clip_id) ? I.CircleCheck : I.Circle} size={20} color={undefined} />}
            onPress={() => toggle(cl.clip_id)}
          />
        ))}
      </Group>
    </Screen>
  );
}

/* ------------------------------------------------------------------ live shares */

export function ShareLiveScreen() {
  const { camera } = useLocalSearchParams<{ camera?: string }>();
  const { t } = useTranslation();
  const { c } = useTheme();
  const toast = useToast();
  const qc = useQueryClient();
  const { site } = useActiveSite();
  const cams = useCameras(site?.site_id);
  const shares = useLiveShares();
  const guard = useWriteGuard('clip:export');
  const [picked, setPicked] = useState<string[]>(camera ? [camera] : []);
  const [mins, setMins] = useState(30);
  const [label, setLabel] = useState('');
  const create = useMutation({
    mutationFn: () => api().createLiveShare({ camera_ids: picked, expires_minutes: mins, ...(label.trim() ? { label: label.trim() } : {}) }),
    onSuccess: (s) => {
      haptic.confirm();
      void qc.invalidateQueries({ queryKey: qk.shares });
      void Share.share({ message: t('share.message', { url: s.url ?? '', minutes: mins }) }).catch(() => undefined);
      setPicked([]);
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api().revokeLiveShare(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.shares });
      toast.show({ message: t('share.revoked'), tone: 'success' });
    },
  });
  return (
    <Screen
      title={t('share.title')}
      back
      testID="share-live"
      footer={
        <>
          {guard ? <Text variant="caption" tone="muted">{guard}</Text> : null}
          <Button label={t('share.create', { minutes: mins })} icon={I.Link2} variant="primary" size="lg" full disabled={!!guard || !picked.length} loading={create.isPending} onPress={() => create.mutate()} testID="create-share" />
        </>
      }
    >
      <Banner inline tone="info" icon={I.ShieldCheck} title={t('share.explainTitle')} body={t('share.explain')} />
      <Text variant="eyebrow" tone="faint">{t('share.which')}</Text>
      <ChipRow>
        {(cams.data?.items ?? []).map((x) => (
          <Chip key={x.camera_id} label={x.name} selected={picked.includes(x.camera_id)} onPress={() => setPicked((p) => (p.includes(x.camera_id) ? p.filter((y) => y !== x.camera_id) : [...p, x.camera_id]))} />
        ))}
      </ChipRow>
      <Text variant="eyebrow" tone="faint">{t('share.howLong')}</Text>
      <Segmented value={String(mins)} onChange={(v) => setMins(Number(v))} options={[15, 30, 60, 120].map((m) => ({ value: String(m), label: t('share.minutes', { count: m }) }))} />
      <TextField label={t('share.label')} value={label} onChangeText={setLabel} placeholder={t('share.labelPlaceholder')} />
      <Text variant="eyebrow" tone="faint">{t('share.active')}</Text>
      <QueryView q={shares} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.Link2, title: t('share.none') }}>
        {(d) => (
          <Group>
            {d.items.map((s) => (
              <ListRow
                key={s.id}
                title={s.label ?? t('share.untitled')}
                subtitle={t('share.rowSub', { count: s.camera_ids.length, time: timeIst(s.expires_at), views: s.views })}
                icon={I.Link2}
                iconColor={c.primary}
                right={<Button label={t('share.revoke')} variant="dangerOutline" size="sm" onPress={() => revoke.mutate(s.id)} />}
              />
            ))}
          </Group>
        )}
      </QueryView>
    </Screen>
  );
}

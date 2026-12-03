/**
 * Alert detail: clip player (event markers, scrub, frame-step, snapshot), AI verification,
 * response actions (sticky), escalation chain status, timeline and evidence tools.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Share, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAlertAction } from '@/data/actions';
import { useAlert, useCameras, useEvent } from '@/data/queries';
import { Badge, SeverityPill } from '@/ds/Badge';
import { Banner } from '@/ds/Banner';
import { IconButton } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { ListRow, Group } from '@/ds/controls';
import { I } from '@/ds/icons';
import { CardSkeleton, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { Timeline } from '@/ds/Timeline';
import { useTheme } from '@/ds/theme';
import { formatIst, formatRelative, timeIst } from '@/lib/time';
import { AlertActions, EscalationChain, VerificationCard } from '@/wm/alerts';
import { ruleLabel, useLoc } from '@/wm/format';
import { useCan, useWriteGuard } from '@/wm/hooks';
import { ClipPlayer } from '@/wm/media';
import { Screen } from '@/wm/Screen';
import { SnoozeSheet } from '@/wm/SnoozeSheet';

export function AlertDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const q = useAlert(id ?? '');
  const a = q.data;
  const ev = useEvent(a?.event_id);
  const cams = useCameras(a?.site_id);
  const act = useAlertAction();
  const guard = useWriteGuard('alerts:ack');
  const canExport = useCan('clip:export');
  const [snooze, setSnooze] = useState(false);

  if (!a) {
    return (
      <Screen title={t('alerts.detailTitle')} back testID="alert-detail">
        {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <>
            <CardSkeleton h={200} />
            <CardSkeleton h={120} />
          </>
        )}
      </Screen>
    );
  }

  const cam = cams.data?.items.find((x) => x.camera_id === a.camera_id);
  const open = a.status === 'open' || a.status === 'escalated';
  const title = loc(a.title, ruleLabel(a.rule_id, t));
  // Clip covers 10 s before → 20 s after the event start.
  const markers = [
    { at: 10, label: t('clip.eventStart'), severity: a.severity },
    { at: 14, label: ruleLabel(a.rule_id, t) },
  ];

  const share = () =>
    void Share.share({ message: t('alerts.shareText', { title, where: [a.camera_name, a.site_name].filter(Boolean).join(', '), time: formatIst(a.created_at) }) }).catch(() => undefined);

  return (
    <Screen
      title={t('alerts.detailTitle')}
      subtitle={formatRelative(a.created_at, t)}
      back
      testID="alert-detail"
      onRefresh={() => void q.refetch()}
      refreshing={q.isRefetching}
      right={<IconButton icon={I.Share2} label={t('common.share')} onPress={share} />}
      footer={open ? <AlertActions onAction={(x) => void act(a, x)} disabledReason={guard} /> : undefined}
    >
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <SeverityPill severity={a.severity} label={t(`severity.${a.severity}`)} />
          <Badge label={t(`alertStatus.${a.status}`)} tone={open ? (a.status === 'escalated' ? 'gold' : 'primary') : a.status === 'real_incident' ? 'danger' : 'success'} />
          {a.legal_hold ? <Badge label={t('evidence.legalHold')} icon={I.Lock} tone="info" /> : null}
        </View>
        <Text variant="title" accessibilityRole="header">
          {a.unverified ? `${t('alerts.unverified')}: ` : ''}
          {title}
        </Text>
        <Text variant="body" tone="muted">{[a.camera_name, a.site_name, `${timeIst(a.created_at)} IST`].filter(Boolean).join(' · ')}</Text>
      </View>

      {a.clip_status === 'pending' ? <Banner inline tone="info" icon={I.Loader} title={t('alerts.clipPending')} /> : null}
      <ClipPlayer url={a.clip_url} kind={cam?.kind} seed={a.alert_id} duration={30} markers={markers} label={t('alerts.clipA11y', { title })} />

      <VerificationCard alert={a} event={ev.data} />

      {loc(a.body) ? (
        <Card>
          <Text variant="body">{loc(a.body)}</Text>
        </Card>
      ) : null}

      <EscalationChain alert={a} />

      <Card title={t('alerts.timeline')}>
        <Timeline
          items={[
            { key: 'det', icon: I.ScanSearch, title: t('alerts.tl.detected'), meta: timeIst(a.event_started_at ?? a.created_at), tone: c.sev[a.severity] },
            { key: 'sent', icon: I.Send, title: t('alerts.tl.sent'), meta: timeIst(a.created_at) },
            ...(a.status === 'escalated' ? [{ key: 'esc', icon: I.PhoneCall, title: t('alerts.tl.escalated', { level: a.escalation_level ?? 2 }), tone: c.gold }] : []),
            ...(a.acked_at && a.status !== 'open' ? [{ key: 'ack', icon: I.Check, title: t(`alertStatus.${a.status}`), subtitle: a.acked_by_name ?? undefined, meta: timeIst(a.acked_at), tone: c.success }] : []),
          ]}
        />
      </Card>

      <Group title={t('alerts.more')}>
        {a.thread_id ? <ListRow title={t('incidents.open')} icon={I.MessageSquare} onPress={() => router.push(`/incident/${a.thread_id}`)} /> : null}
        {a.camera_id ? <ListRow title={t('alerts.watchLive')} icon={I.Video} onPress={() => router.push(`/camera/${a.camera_id}`)} /> : null}
        {a.camera_id ? <ListRow title={t('alerts.playbackAround')} icon={I.History} onPress={() => router.push({ pathname: '/playback', params: { camera: a.camera_id!, at: a.created_at } })} /> : null}
        <ListRow
          title={t('evidence.create')}
          icon={I.Archive}
          subtitle={canExport ? t('evidence.createHint') : t('states.deniedAction')}
          disabled={!canExport}
          onPress={() => router.push({ pathname: '/evidence/new', params: { alert: a.alert_id } })}
          testID="create-evidence"
        />
        <ListRow title={t('snoozes.snoozeThis')} icon={I.BellOff} onPress={() => setSnooze(true)} testID="snooze-open" />
      </Group>
      {a.clip_sha256 ? <Text variant="mono" tone="faint">{t('alerts.evidenceHash', { hash: a.clip_sha256.slice(0, 16) })}</Text> : null}

      <SnoozeSheet visible={snooze} onClose={() => setSnooze(false)} cameraId={a.camera_id} cameraName={a.camera_name} ruleId={a.rule_id} alertId={a.alert_id} severity={a.severity} />
    </Screen>
  );
}

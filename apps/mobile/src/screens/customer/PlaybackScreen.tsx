/**
 * Recorded playback by time: pick camera + day, see the 24 h coverage strip (recorded,
 * gaps with reason, event markers), tap/drag to a time, play from there. Uses
 * GET /cameras/{id}/recordings for the index and POST /cameras/{id}/playback for the stream.
 */
import { useMutation } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { useTranslation } from 'react-i18next';

import { isApiError } from '@/api/errors';
import { api, useActiveSite, useCameras, useRecordings } from '@/data/queries';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { CoverageStrip } from '@/ds/charts';
import { Chip, ChipRow, ListRow } from '@/ds/controls';
import { I } from '@/ds/icons';
import { CardSkeleton, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { useLatest, useNow, usePanResponder } from '@/lib/hooks';
import { dayIst, timeIst } from '@/lib/time';
import { ruleLabel } from '@/wm/format';
import { ClipPlayer } from '@/wm/media';
import { Screen } from '@/wm/Screen';

const DAY = 86_400_000;
const IST = 330 * 60_000;
/** Start of the IST day `offset` days ago, as epoch ms. */
const dayStartAt = (now: number, offset: number) => Math.floor((now + IST) / DAY) * DAY - IST - offset * DAY;

export function PlaybackScreen() {
  const params = useLocalSearchParams<{ camera?: string; at?: string }>();
  const { t } = useTranslation();
  const { c } = useTheme();
  const { site } = useActiveSite();
  const cams = useCameras(site?.site_id);
  const [camId, setCamId] = useState<string | null>(params.camera ?? null);
  const now = useNow(60_000);
  const dayStart = (o: number) => dayStartAt(now, o);
  const initialOffset = params.at ? Math.max(0, Math.floor((dayStart(0) + DAY - Date.parse(params.at)) / DAY)) : 0;
  const [offset, setOffset] = useState(initialOffset);
  const from = dayStart(offset);
  const to = Math.min(from + DAY, now);
  const cam = cams.data?.items.find((x) => x.camera_id === camId) ?? cams.data?.items[0];
  const rec = useRecordings(cam?.camera_id ?? '', new Date(from).toISOString(), new Date(to).toISOString());
  const [pos, setPos] = useState<number>(() => (params.at ? (Date.parse(params.at) - from) / DAY : Math.max(0, (to - from - 15 * 60_000) / DAY)));
  const [width, setWidth] = useState(0);
  const posRef = useLatest({ width, set: setPos });
  const pan = usePanResponder(() => ({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => posRef.current.width && posRef.current.set(Math.max(0, Math.min(1, e.nativeEvent.locationX / posRef.current.width))),
      onPanResponderMove: (e) => posRef.current.width && posRef.current.set(Math.max(0, Math.min(1, e.nativeEvent.locationX / posRef.current.width))),
    }));
  const pb = useMutation({ mutationFn: (start: number) => api().playback(cam!.camera_id, { from: new Date(start).toISOString(), to: new Date(Math.min(start + 10 * 60_000, Date.now())).toISOString() }) });
  const { reset } = pb;
  useEffect(() => reset(), [cam?.camera_id, offset, reset]);

  const atMs = from + pos * DAY;
  const segments = useMemo(() => {
    const r = rec.data;
    if (!r) return [];
    const f = (iso: string) => (Date.parse(iso) - from) / DAY;
    return [
      ...r.segments.map((s) => ({ start: f(s.start), end: f(s.end), kind: 'ok' as const })),
      ...r.gaps.map((g) => ({ start: f(g.start), end: f(g.end), kind: 'gap' as const })),
      ...r.events.map((e) => ({ start: f(e.at), end: f(e.at), kind: 'event' as const, color: c.chart[e.severity] })),
    ];
  }, [rec.data, from, c]);
  const inGap = rec.data?.gaps.find((g) => Date.parse(g.start) <= atMs && Date.parse(g.end) >= atMs);
  const future = atMs > now;

  return (
    <Screen title={t('playback.title')} back testID="playback">
      <ChipRow>
        {(cams.data?.items ?? []).map((x) => (
          <Chip key={x.camera_id} label={x.name} selected={x.camera_id === cam?.camera_id} onPress={() => setCamId(x.camera_id)} />
        ))}
      </ChipRow>
      <ChipRow>
        {[0, 1, 2, 3, 4, 5, 6].map((o) => (
          <Chip key={o} label={o === 0 ? t('time.today') : o === 1 ? t('time.yesterday') : dayIst(new Date(dayStart(o) + 3600_000).toISOString())} selected={o === offset} onPress={() => setOffset(o)} testID={`day-${o}`} />
        ))}
      </ChipRow>

      {pb.data ? (
        <ClipPlayer url={pb.data.url} kind={cam?.kind} seed={`${cam?.camera_id}-${Math.round(atMs / 60000)}`} duration={600} label={t('playback.a11y', { camera: cam?.name ?? '', time: timeIst(new Date(atMs).toISOString()) })} />
      ) : pb.error ? (
        isApiError(pb.error) && pb.error.status === 503 ? <Banner inline tone="info" icon={I.Wrench} title={t('live.maintenance')} body={t('playback.maintenanceBody')} /> : <ErrorState error={pb.error} onRetry={() => pb.mutate(atMs)} />
      ) : null}

      <Card title={t('playback.timeline')} subtitle={rec.data ? t('playback.retention', { days: rec.data.retention_days }) : undefined}>
        {rec.data === undefined ? (
          rec.error ? <ErrorState error={rec.error} onRetry={() => void rec.refetch()} /> : <CardSkeleton h={60} />
        ) : (
          <View style={{ gap: 8 }}>
            <View
              onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
              {...pan.panHandlers}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={t('playback.pickTime')}
              accessibilityValue={{ text: timeIst(new Date(atMs).toISOString()) }}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={(e) => setPos((p) => Math.max(0, Math.min(1, p + (e.nativeEvent.actionName === 'increment' ? 1 : -1) / 96)))}
              style={{ paddingVertical: 10 }}
              testID="playback-strip"
            >
              <CoverageStrip segments={segments} height={28} />
              <View pointerEvents="none" style={{ position: 'absolute', left: `${pos * 100}%`, top: 2, bottom: 2, width: 2, marginLeft: -1, backgroundColor: c.foreground }} />
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              {['00', '06', '12', '18', '24'].map((h) => (
                <Text key={h} variant="caption" tone="faint">{h}:00</Text>
              ))}
            </View>
            <View style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap' }}>
              <Legend color={c.primary} label={t('playback.recorded')} />
              <Legend color={c.destructive} label={t('playback.gap')} />
              <Legend color={c.goldSolid} label={t('playback.event')} />
            </View>
          </View>
        )}
      </Card>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1 }}>
          <Text variant="caption" tone="muted">{t('playback.selected')}</Text>
          <Text variant="num">{timeIst(new Date(atMs).toISOString())}</Text>
        </View>
        <Button label={t('playback.playFrom')} icon={I.Play} variant="primary" size="lg" disabled={!cam || future || !!inGap} loading={pb.isPending} onPress={() => pb.mutate(atMs)} testID="play-from" />
      </View>
      {inGap ? <Banner inline tone="warning" icon={I.VideoOff} title={t('playback.inGap')} body={t(`playback.gapReason.${inGap.reason}`)} /> : null}

      {rec.data?.events.length ? (
        <Card title={t('playback.events')}>
          <View>
            {[...rec.data.events].sort((x, y) => Date.parse(x.at) - Date.parse(y.at)).map((e) => (
              <ListRow
                key={e.id}
                title={ruleLabel(e.rule_id, t)}
                value={timeIst(e.at)}
                leading={<View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.chart[e.severity] }} />}
                accessibilityHint={t('playback.jumpHint')}
                onPress={() => setPos((Date.parse(e.at) - from) / DAY)}
                chevron
              />
            ))}
          </View>
        </Card>
      ) : null}
    </Screen>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: color }} />
      <Text variant="caption" tone="muted">{label}</Text>
    </View>
  );
}

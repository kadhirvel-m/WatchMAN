/**
 * Event search: plain-language text ("person near the safe after 9 pm"), voice (A10: 2 min
 * cap; the note is transcribed server-side), quick filters, results with snapshot, and
 * "find this person on other cameras" (appearance search).
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { Severity } from '@/api/types';
import { getConfig } from '@/config/env';
import { api, qk, useActiveSite, useCameras } from '@/data/queries';
import { Badge, SeverityPill } from '@/ds/Badge';
import { Button, IconButton } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Chip, ChipRow, TextField } from '@/ds/controls';
import { I } from '@/ds/icons';
import { BottomSheet } from '@/ds/Sheet';
import { EmptyState, ErrorState, ListSkeleton } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { clock, dayIst, timeIst } from '@/lib/time';
import { MAX_VOICE_SECONDS, useVoiceNote } from '@/features/assistant/useVoiceNote';
import { ruleLabel } from '@/wm/format';
import { SnapshotView } from '@/wm/media';
import { Screen } from '@/wm/Screen';

const SUGGESTIONS = ['s1', 's2', 's3', 's4'] as const;
type Range = 'today' | '7d' | '30d';

export function SearchScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { site } = useActiveSite();
  const cams = useCameras(site?.site_id);
  const [text, setText] = useState('');
  const [query, setQuery] = useState<string | null>(null);
  const [range, setRange] = useState<Range>('7d');
  const [sev, setSev] = useState<Severity | null>(null);
  const [similarFor, setSimilarFor] = useState<string | null>(null);
  const from = new Date(Date.now() - (range === 'today' ? 1 : range === '7d' ? 7 : 30) * 86_400_000).toISOString();
  const res = useQuery({
    queryKey: qk.search(query ?? '', { range, sev, site: site?.site_id }),
    queryFn: () => api().searchEvents({ q: query ?? '', from, ...(sev ? { severity: sev } : {}), ...(site ? { site_id: site.site_id } : {}) }),
    enabled: query !== null,
  });
  const similar = useMutation({ mutationFn: (eventId: string) => api().appearanceSearch({ kind: 'person', event_id: eventId, ...(site ? { site_id: site.site_id } : {}) }) });

  const onVoice = useCallback(
    (n: { durationS: number }) => {
      // Mock mode has no speech-to-text: fill an example query so the flow is demonstrable.
      const heard = getConfig().mock ? t('search.voiceExample') : '';
      if (heard) {
        setText(heard);
        setQuery(heard);
      }
      void n;
    },
    [t],
  );
  const voice = useVoiceNote(onVoice);
  const run = (v: string) => {
    setText(v);
    setQuery(v.trim());
  };
  const camName = (id?: string | null) => cams.data?.items.find((x) => x.camera_id === id)?.name ?? '';
  const camKind = (id?: string | null) => cams.data?.items.find((x) => x.camera_id === id)?.kind;

  return (
    <Screen
      title={t('search.title')}
      back
      testID="search"
      header={
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
            <View style={{ flex: 1 }}>
              <TextField
                label={t('search.label')}
                value={text}
                onChangeText={setText}
                placeholder={t('search.placeholder')}
                icon={I.Search}
                returnKeyType="search"
                onSubmitEditing={() => run(text)}
                testID="search-input"
              />
            </View>
            <IconButton
              icon={voice.state === 'recording' ? I.Square : I.Mic}
              label={voice.state === 'recording' ? t('assistant.stopRecording') : t('search.voice')}
              filled
              tone={voice.state === 'recording' ? c.destructive : c.primary}
              onPress={() => void (voice.state === 'recording' ? voice.stop() : voice.start())}
              testID="search-voice"
            />
          </View>
          {voice.state === 'recording' ? (
            <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">{t('assistant.recording', { time: clock(voice.seconds), max: clock(MAX_VOICE_SECONDS) })}</Text>
          ) : voice.state === 'denied' ? (
            <Text variant="caption" tone="warning">{t('permissions.micDenied')}</Text>
          ) : null}
          <ChipRow>
            {(['today', '7d', '30d'] as const).map((r) => (
              <Chip key={r} label={t(`search.range.${r}`)} selected={range === r} onPress={() => setRange(r)} />
            ))}
            {(['critical', 'high', 'medium'] as const).map((s) => (
              <Chip key={s} label={t(`severity.${s}`)} selected={sev === s} onPress={() => setSev(sev === s ? null : s)} />
            ))}
          </ChipRow>
        </View>
      }
    >
      {query === null ? (
        <View style={{ gap: 10 }}>
          <Text variant="eyebrow" tone="faint">{t('search.try')}</Text>
          {SUGGESTIONS.map((s) => (
            <Pressable key={s} onPress={() => run(t(`search.suggest.${s}`))} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: 'row', gap: 10, alignItems: 'center', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: pressed ? c.surface2 : c.surface })}>
              <I.Sparkles size={16} color={c.gold} />
              <Text variant="body" style={{ flex: 1 }}>{t(`search.suggest.${s}`)}</Text>
            </Pressable>
          ))}
          <Text variant="caption" tone="faint">{t('search.privacy')}</Text>
        </View>
      ) : res.data === undefined ? (
        res.error ? <ErrorState error={res.error} onRetry={() => void res.refetch()} /> : <ListSkeleton rows={4} media />
      ) : res.data.items.length === 0 ? (
        <EmptyState icon={I.ScanSearch} title={t('search.none')} body={t('search.noneBody')} actionLabel={t('search.widen')} onAction={() => setRange('30d')} />
      ) : (
        <View style={{ gap: 10 }} testID="search-results">
          <Text variant="caption" tone="muted">{t('search.results', { count: res.data.items.length })}</Text>
          {res.data.items.map((e) => (
            <Card key={e.event_id} padded={false}>
              <View style={{ flexDirection: 'row', gap: 12, padding: 10 }}>
                <View style={{ width: 120 }}>
                  <SnapshotView kind={camKind(e.camera_id)} seed={e.event_id} label={camName(e.camera_id)} />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text variant="label" weight="600" numberOfLines={2}>{e.caption ?? ruleLabel(e.rule_id, t)}</Text>
                  <Text variant="caption" tone="muted">{[camName(e.camera_id), `${dayIst(e.detected_at)} ${timeIst(e.detected_at)}`].filter(Boolean).join(' · ')}</Text>
                  <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                    {e.severity ? <SeverityPill severity={e.severity} label={t(`severity.${e.severity}`)} /> : null}
                    {e.confidence ? <Badge label={t('search.match', { pct: Math.round(e.confidence * 100) })} /> : null}
                  </View>
                </View>
              </View>
              <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: c.borderSubtle }}>
                <View style={{ flex: 1 }}>
                  <Button label={t('search.open')} variant="ghost" full size="sm" onPress={() => router.push({ pathname: '/playback', params: { camera: e.camera_id ?? '', at: e.detected_at ?? '' } })} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button
                    label={t('search.similar')}
                    icon={I.Users}
                    variant="ghost"
                    full
                    size="sm"
                    onPress={() => {
                      setSimilarFor(e.event_id);
                      similar.mutate(e.event_id);
                    }}
                  />
                </View>
              </View>
            </Card>
          ))}
        </View>
      )}

      <BottomSheet visible={!!similarFor} onClose={() => setSimilarFor(null)} title={t('search.similarTitle')} subtitle={similar.data ? t('search.similarTook', { ms: similar.data.took_ms }) : undefined}>
        {similar.isPending ? <ListSkeleton rows={3} media /> : null}
        {similar.error ? <ErrorState error={similar.error} /> : null}
        {(similar.data?.results ?? []).map((r, i) => (
          <View key={i} style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
            <View style={{ width: 96 }}>
              <SnapshotView kind={camKind(r.camera_id)} seed={`${r.camera_id}-${i}`} label={r.camera_name ?? ''} />
            </View>
            <View style={{ flex: 1 }}>
              <Text variant="label" weight="600">{r.camera_name}</Text>
              <Text variant="caption" tone="muted">{`${timeIst(r.at)} · ${r.caption ?? ''}`}</Text>
            </View>
            <Badge label={`${Math.round(r.score * 100)}%`} tone={r.score > 0.8 ? 'success' : 'neutral'} />
          </View>
        ))}
        <Text variant="caption" tone="faint">{t('search.similarNote')}</Text>
      </BottomSheet>
    </Screen>
  );
}

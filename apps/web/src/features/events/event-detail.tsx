'use client';
/**
 * /events/[id] — one detection: signed snapshot with the detector's boxes drawn on top, AI verification
 * (verified / unverified / rejected with the reason), attributes, and actions — save a clip, play from the recorder,
 * look for the same person on other cameras.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { History, ScanSearch, Scissors, ShieldCheck, ShieldQuestion, ShieldX } from 'lucide-react';
import { ApiError, api, get } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { asRecord } from '@/lib/api/json';
import { useMe } from '@/components/common/me-context';
import { SeverityBadge } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { useCrumb } from '@/components/shell/shell-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { ClipDialog } from '@/features/live/camera-live';
import { useFmt } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { BackLink, DetailSkeleton, HashChip, KeyValues, MonError, Section, useRuleNames } from '@/features/monitor-shared/ui';

interface Box {
  label: string;
  score: number;
  bbox: [number, number, number, number];
}
function boxesOf(objects: unknown): Box[] {
  if (!Array.isArray(objects)) return [];
  return objects.flatMap((o) => {
    const r = asRecord(o);
    const b = r.bbox;
    if (!Array.isArray(b) || b.length !== 4 || !b.every((n) => typeof n === 'number' && n >= 0 && n <= 1)) return [];
    return [{ label: typeof r.class === 'string' ? r.class : '', score: typeof r.score === 'number' ? r.score : 0, bbox: b as Box['bbox'] }];
  });
}

export function EventDetail({ id }: { id: string }) {
  const t = useTranslations('eventSearch.detail');
  const te = useTranslations('eventSearch');
  const tg = useTranslations('monShared');
  const names = useNames();
  const rule = useRuleNames();
  const fmt = useFmt();
  const { can } = useMe();
  const [clip, setClip] = useState(false);
  const q = useQuery({ queryKey: ['events', 'one', id], queryFn: () => get('/events/{id}', { params: { id } }), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const e = q.data;
  useCrumb(e ? rule(e.rule_id) : undefined);
  const snap = useQuery({
    queryKey: ['event-snapshot', id, e?.snapshot_key],
    queryFn: () => api.storageUrl('snapshots', e!.snapshot_key!),
    enabled: Boolean(e?.snapshot_key),
    retry: false,
    staleTime: 4 * 60_000,
  });
  if (q.isPending) return <DetailSkeleton />;
  if (q.error || !e) {
    return (
      <>
        <BackLink href="/events" label={t('back')} />
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      </>
    );
  }
  const ver = asRecord(e.verification);
  const status = e.verification_status ?? (typeof ver.status === 'string' ? ver.status : null);
  const boxes = boxesOf(e.objects);
  const attrs = Object.entries(asRecord(e.attributes)).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v));
  const title = e.caption || rule(e.rule_id);
  const startMs = Date.parse(e.started_at ?? '');
  const VerIcon = status === 'verified' ? ShieldCheck : status === 'rejected' ? ShieldX : ShieldQuestion;
  return (
    <>
      <BackLink href="/events" label={t('back')} />
      <PageHeader
        title={title}
        description={`${names.camera(e.camera_id)} · ${names.site(e.site_id)} · ${fmt.dateTime(e.started_at)}`}
        meta={
          <span className="flex flex-wrap gap-1.5">
            <SeverityBadge severity={e.severity} />
            {status ? <Badge tone={status === 'verified' ? 'success' : status === 'rejected' ? 'neutral' : 'warning'}>{te(`verification.${status as 'verified'}`)}</Badge> : null}
            {e.legal_hold ? <Badge tone="gold">{tg('legalHold')}</Badge> : null}
          </span>
        }
        actions={
          <>
            {e.camera_id && Number.isFinite(startMs) ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/playback?camera=${e.camera_id}&at=${encodeURIComponent(new Date(startMs - 10_000).toISOString())}`}>
                  <History aria-hidden /> {t('playback')}
                </Link>
              </Button>
            ) : null}
            {e.camera_id && (can('clips:view') || can('evidence:export')) ? (
              <Button size="sm" variant="secondary" onClick={() => setClip(true)} data-testid="event-save-clip">
                <Scissors aria-hidden /> {t('saveClip')}
              </Button>
            ) : null}
            {boxes.some((b) => b.label === 'person') ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/search/appearance?event=${e.id}`}>
                  <ScanSearch aria-hidden /> {t('findElsewhere')}
                </Link>
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="overflow-hidden p-2">
          <figure className="relative aspect-video overflow-hidden rounded-xl bg-video" data-testid="event-snapshot">
            {e.snapshot_key ? (
              <>
                <SignedImg src={snap.data?.url} alt={t('snapshotOf', { title })} className="absolute inset-0 size-full object-contain" fallbackLabel={t('noSnapshot')} />
                {snap.data ? (
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full" aria-hidden>
                    {boxes.map((b, i) => (
                      <g key={i}>
                        <rect x={b.bbox[0] * 100} y={b.bbox[1] * 100} width={b.bbox[2] * 100} height={b.bbox[3] * 100} fill="none" stroke="var(--sev-high)" strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
                      </g>
                    ))}
                  </svg>
                ) : null}
                {boxes.length ? (
                  <ul className="absolute bottom-2 start-2 flex flex-wrap gap-1">
                    {boxes.map((b, i) => (
                      <li key={i}><Badge size="sm" tone="neutral" className="bg-black/60 text-white">{t('box', { label: b.label || t('object'), pct: Math.round(b.score * 100) })}</Badge></li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : (
              <div className="grid size-full place-items-center px-6 text-center text-sm text-white/70">{t('noSnapshot')}</div>
            )}
          </figure>
          <figcaption className="px-1 pt-2 text-xs text-muted-foreground">
            {t('snapshotAt')} <Time value={e.started_at} mode="time" />
          </figcaption>
        </Card>
        <div className="grid content-start gap-4">
          <Section title={t('verification')} icon={<VerIcon />}>
            <p className="text-[13px]">{status ? t(`verText.${status as 'verified'}`) : t('verText.none')}</p>
            {typeof ver.reason === 'string' ? <p className="mt-1 text-xs text-muted-foreground">{t('reason', { reason: ver.reason })}</p> : null}
            {typeof ver.score === 'number' ? <p className="mt-1 text-xs text-muted-foreground">{t('score', { pct: Math.round(ver.score * 100) })}</p> : null}
          </Section>
          <Section title={t('facts')}>
            <KeyValues
              items={[
                { label: t('rule'), value: rule(e.rule_id) },
                { label: tg('camera'), value: names.camera(e.camera_id) },
                { label: tg('site'), value: names.site(e.site_id) },
                { label: t('started'), value: <Time value={e.started_at} /> },
                { label: t('ended'), value: e.ended_at ? <Time value={e.ended_at} /> : t('ongoing') },
                { label: te('cols.confidence'), value: fmt.pct(e.confidence) },
                ...attrs.map(([k, v]) => ({ label: t.has(`attr.${k}`) ? t(`attr.${k}` as 'attr.plate') : k, value: String(v), mono: k === 'plate' })),
                { label: t('trace'), value: <HashChip value={e.trace_id} label={t('copyTrace')} />, hidden: !e.trace_id },
              ]}
            />
          </Section>
        </div>
      </div>
      {clip && e.camera_id ? <ClipDialog cameraId={e.camera_id} eventId={e.id ?? undefined} defaultEnd={Date.parse(e.ended_at ?? '') || startMs + 60_000} onClose={() => setClip(false)} /> : null}
    </>
  );
}

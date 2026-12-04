'use client';
/**
 * /synopsis — BL-14 overnight synopsis: every armed night condensed into one short reel of everything that moved,
 * with a written summary and tap-through to each full clip. "Nothing detected" nights are a calm confirmation.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { Car, Clapperboard, Dog, Loader2, MoonStar, User } from 'lucide-react';
import { get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames, useSites } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState } from '@/components/ds/states';
import { DAY, isPlayableStream, safeMediaUrl, useFmt } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { ListSkeleton, MonError } from '@/features/monitor-shared/ui';
import { cn, localized } from '@/lib/utils';

type Reel = ResponseOf<'/synopsis-reels', 'get'>['items'][number];
const classIcon = (c: string) => (c === 'vehicle' || c === 'car' ? Car : c === 'animal' || c === 'dog' ? Dog : User);

export function SynopsisView() {
  const t = useTranslations('ops.synopsis');
  const tg = useTranslations('monShared');
  const sites = useSites();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const [site, setSite] = useState('all');
  const from = new Date(now - 14 * DAY).toISOString().slice(0, 10);
  const q = useQuery({
    queryKey: ['synopsis', from, site],
    queryFn: () => get('/synopsis-reels', { query: { from: `${from}T00:00:00Z`, ...(site !== 'all' ? { site_id: site } : {}) } }),
    refetchInterval: (query) => (query.state.data?.items.some((r) => r.status === 'building') ? 5000 : false),
  });
  const reels = useMemo(() => [...(q.data?.items ?? [])].sort((a, b) => b.night.localeCompare(a.night)), [q.data]);
  const [sel, setSel] = useState<string | null>(null);
  const current = reels.find((r) => r.id === sel) ?? reels.find((r) => r.status === 'ready') ?? reels[0];
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <Card className="mb-4 p-3">
        <div className="w-52 max-w-full">
          <Select size="sm" label={tg('site')} value={site} onValueChange={setSite} options={[{ value: 'all', label: tg('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))]} />
        </div>
      </Card>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : q.isPending ? (
        <Card><ListSkeleton rows={4} /></Card>
      ) : reels.length === 0 ? (
        <Card><EmptyState icon={<MoonStar />} title={t('empty')} description={t('emptyHint')} /></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          {current ? <ReelPlayer r={current} /> : null}
          <Card className="self-start overflow-hidden">
            <ul className="scrollbar-thin max-h-[36rem] divide-y divide-border overflow-y-auto" aria-label={t('nights')}>
              {reels.map((r) => <NightRow key={r.id} r={r} active={r.id === current?.id} onSelect={() => setSel(r.id)} />)}
            </ul>
          </Card>
        </div>
      )}
    </>
  );
}

function NightRow({ r, active, onSelect }: { r: Reel; active: boolean; onSelect: () => void }) {
  const t = useTranslations('ops.synopsis');
  const fmt = useFmt();
  const names = useNames();
  return (
    <li>
      <button type="button" onClick={onSelect} aria-current={active ? 'true' : undefined} className={cn('flex w-full items-center gap-3 p-3 text-start hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring', active && 'bg-surface-2')}>
        <SignedImg src={r.thumbnail_url} alt="" className="aspect-video w-20 shrink-0 rounded object-cover" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{fmt.date(`${r.night}T12:00:00+05:30`, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
          <span className="block truncate text-xs text-muted-foreground">{names.site(r.site_id)}</span>
        </span>
        {r.status === 'empty' ? <Badge size="sm" tone="success">{t('quiet')}</Badge> : r.status === 'building' ? <Badge size="sm" tone="info"><Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />{t('building')}</Badge> : r.status === 'failed' ? <Badge size="sm" tone="danger">{t('failed')}</Badge> : <Badge size="sm" tone="neutral">{t('objects', { count: r.objects })}</Badge>}
      </button>
    </li>
  );
}

function ReelPlayer({ r }: { r: Reel }) {
  const t = useTranslations('ops.synopsis');
  const fmt = useFmt();
  const locale = useLocale();
  const names = useNames();
  const video = safeMediaUrl(r.video_url, false);
  return (
    <Card data-testid="synopsis-reel" className="self-start">
      <div className="relative aspect-video overflow-hidden rounded-t-xl bg-video">
        {r.status === 'ready' && video && isPlayableStream(video) ? (
          <video src={video} poster={safeMediaUrl(r.thumbnail_url) ?? undefined} controls playsInline className="size-full object-contain" aria-label={t('reelLabel', { night: r.night })} />
        ) : r.status === 'ready' ? (
          <SignedImg src={r.thumbnail_url} alt={t('reelLabel', { night: r.night })} className="size-full object-cover" />
        ) : (
          <div className="grid size-full place-items-center p-6 text-center text-sm text-white/80">
            {r.status === 'empty' ? <span><MoonStar className="mx-auto mb-2 size-8" aria-hidden />{t('nothing')}</span> : r.status === 'building' ? <span aria-live="polite"><Loader2 className="mx-auto mb-2 size-8 animate-spin motion-reduce:animate-none" aria-hidden />{t('buildingHint')}</span> : <span>{t('failedHint')}</span>}
          </div>
        )}
        {r.duration_s ? <span className="absolute end-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-2xs text-white tabular-nums">{fmt.duration(r.duration_s)}</span> : null}
      </div>
      <CardContent className="grid gap-3 pt-4">
        <div>
          <p className="font-semibold">{t('nightOf', { night: fmt.date(`${r.night}T12:00:00+05:30`, { weekday: 'long', day: 'numeric', month: 'long' }) })}</p>
          <p className="text-xs text-muted-foreground tabular-nums">{t('armedWindow', { from: fmt.time(r.armed_from), to: fmt.time(r.armed_to) })} · {names.site(r.site_id)}</p>
        </div>
        <p className="text-sm">{localized(r.summary, locale)}</p>
        {r.items.length ? (
          <ol className="grid gap-1.5" aria-label={t('moments')}>
            {r.items.map((i, idx) => {
              const Icon = classIcon(i.class);
              return (
                <li key={`${i.at}${idx}`} className="flex items-center gap-2 text-sm">
                  <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="tabular-nums text-muted-foreground">{fmt.time(i.at)}</span>
                  <span className="min-w-0 flex-1 truncate">{t(`class.${['person', 'vehicle', 'animal'].includes(i.class) ? (i.class as 'person') : 'other'}`)} · {names.camera(i.camera_id)}</span>
                  {i.clip_id ? (
                    <Link href={`/clips/${i.clip_id}`} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                      <Clapperboard className="size-3.5" aria-hidden />
                      {t('fullClip')}
                    </Link>
                  ) : (
                    <Link href={`/playback?camera=${i.camera_id}&at=${encodeURIComponent(i.at)}`} className="text-xs font-medium text-primary hover:underline">{t('recorder')}</Link>
                  )}
                </li>
              );
            })}
          </ol>
        ) : null}
      </CardContent>
    </Card>
  );
}

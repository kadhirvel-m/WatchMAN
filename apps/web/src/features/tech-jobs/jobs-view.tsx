'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { CalendarClock, CloudCheck, HardDrive, List, Map as MapIcon, MapPin, Navigation, Phone, ScanEye, UploadCloud, Wrench } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api/client';
import type { TechJob } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { SegmentedControl, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { cn } from '@/lib/utils';
import { directionsUrl } from '@/features/dealer-shared/model';
import { PRIORITY_TONE, STATUS_TONE, bucketOf, jobMeta, pinFor, type Bucket } from '@/features/tech-shared/model';
import { useJobs } from '@/features/tech-shared/queries';
import { useAutoSync, useQueue } from '@/features/tech-shared/queue';
import { useStoredRaw, writeStored } from '@/features/dealer-shared/storage';

const VIEW_KEY = 'wm.tech.jobs.view';


export function TechJobs() {
  const t = useTranslations('techJobs');
  const tt = useTranslations('tech');
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const q = useJobs();
  // Job meta (priority, auto-opened origin) lives on the survey rows; the list endpoint does not carry it.
  const surveys = useQuery({ queryKey: ['tech', 'surveys'], queryFn: () => get('/site-surveys', { query: { limit: 100 } }), select: (p) => new Map(p.items.map((s) => [s.id ?? '', jobMeta(s)])) });
  const queue = useQueue();
  useAutoSync();
  const [tab, setTab] = useState<Bucket>('today');
  const storedView = useStoredRaw(VIEW_KEY);
  const [chosenView, setView] = useState<'list' | 'map' | null>(null);
  const view = chosenView ?? (storedView === 'map' ? 'map' : 'list');
  const pick = (v: 'list' | 'map') => {
    setView(v);
    writeStored(VIEW_KEY, v);
  };
  const jobs = useMemo(() => q.data?.items ?? [], [q.data]);
  const by = (b: Bucket) => jobs.filter((j) => bucketOf(j, now) === b);
  const shown = by(tab);
  const pending = queue.filter((i) => i.status !== 'conflict').length;
  const conflicts = queue.filter((i) => i.status === 'conflict').length;

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <Link href="/tech/offline" className={buttonVariants({ variant: conflicts ? 'destructive-outline' : 'secondary', size: 'sm' })} data-testid="queue-pill">
            {pending || conflicts ? <UploadCloud aria-hidden /> : <CloudCheck aria-hidden />} {conflicts ? t('queueConflicts', { count: conflicts }) : pending ? t('queuePending', { count: pending }) : t('queueEmpty')}
          </Link>
        }
      />
      {q.data?.cachedAt ? (
        <p role="status" data-testid="jobs-stale" className="mb-3 rounded-md border border-border-strong bg-surface-3 px-3 py-2 text-xs">{t('stale')} <Time value={q.data.cachedAt} mode="relative" /></p>
      ) : null}
      <Tabs value={tab} onValueChange={(v) => setTab(v as Bucket)}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label={t('buckets')}>
            {BUCKETS.map((b) => <TabsTrigger key={b} value={b} count={by(b).length}>{t(`bucket.${b}`)}</TabsTrigger>)}
          </TabsList>
        <SegmentedControl label={t('viewLabel')} value={view} onValueChange={pick} options={[{ value: 'list', label: t('list'), icon: <List /> }, { value: 'map', label: t('map'), icon: <MapIcon /> }]} />
      </div>
      {BUCKETS.map((b) => <TabsContent key={b} value={b}>{b !== tab ? null : q.isPending ? (
        <LoadingRegion className="grid gap-3 md:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-40 rounded-xl" />)}</LoadingRegion>
      ) : q.error && !q.data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : shown.length === 0 ? (
        <EmptyState icon={<CalendarClock />} title={t(`empty.${tab}`)} description={tab === 'today' && by('upcoming').length ? t('nextUp', { count: by('upcoming').length }) : undefined} />
      ) : view === 'map' ? (
        <JobMap jobs={shown} />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2" data-testid="job-list">
          {shown.map((j) => {
            const meta = surveys.data?.get(j.job_id);
            const origin = meta?.origin?.type ?? null;
            const at = typeof j.scheduled_for === 'string' ? j.scheduled_for : null;
            const late = at && j.status === 'assigned' && Date.parse(at) < now;
            return (
              <li key={j.job_id}>
                <Card className={cn('grid gap-3 p-4', j.status === 'cancelled' && 'opacity-70')} data-testid="job-card">
                  <div className="flex items-start justify-between gap-2">
                    <div className="grid min-w-0 gap-0.5">
                      <Link href={`/tech/jobs/${j.job_id}`} className="truncate rounded-sm text-[15px] font-semibold outline-none hover:text-primary focus-visible:outline-2 focus-visible:outline-ring">{j.site_name}</Link>
                      <span className="truncate text-xs text-muted-foreground">{j.tenant_name} · {tt(`kinds.${j.kind}`)}</span>
                    </div>
                    <span className="flex shrink-0 flex-row-reverse flex-wrap items-center justify-start gap-1.5">
                      <Badge tone={STATUS_TONE[j.status]}>{tt(`statuses.${j.status}`)}</Badge>
                      {meta && meta.priority !== 'normal' ? <Badge size="sm" tone={PRIORITY_TONE[meta.priority]}>{t(`priority.${meta.priority}`)}</Badge> : null}
                    </span>
                  </div>
                  {origin ? (
                    <p className={cn('flex items-center gap-1.5 rounded-md px-2 py-1 text-xs', origin === 'recorder_health' ? 'bg-destructive-muted text-destructive' : 'bg-warning-bg text-warning')}>
                      {origin === 'recorder_health' ? <HardDrive className="size-3.5" aria-hidden /> : <ScanEye className="size-3.5" aria-hidden />}
                      {origin === 'recorder_health' ? t('origin.recorder_health', { channel: meta?.origin?.channel ?? '—', ticket: meta?.origin?.ticket ?? '—' }) : t('origin.image_quality', { camera: meta?.origin?.camera ?? '—', score: meta?.origin?.score ?? '—', previous: meta?.origin?.previous ?? '—' })}
                    </p>
                  ) : null}
                  <div className="grid gap-1 text-[13px]">
                    {at ? <p className={cn('flex items-center gap-1.5', late && 'text-destructive')}><CalendarClock className="size-4 text-faint" aria-hidden /> {f.dateTime(new Date(at), { weekday: 'short', hour: 'numeric', minute: '2-digit' })}{late ? ` · ${t('late')}` : ''}</p> : null}
                    {j.address ? <p className="flex items-center gap-1.5 text-muted-foreground"><MapPin className="size-4 shrink-0 text-faint" aria-hidden /> <span className="truncate">{j.address}</span></p> : null}
                    {j.status === 'cancelled' && j.notes ? <p className="text-xs text-faint">{j.notes}</p> : null}
                  </div>
                  {j.status !== 'cancelled' && j.status !== 'completed' ? (
                    <div className="flex flex-wrap gap-2">
                      <Link href={`/tech/jobs/${j.job_id}`} className={buttonVariants({ size: 'sm' })}><Wrench aria-hidden /> {t('open')}</Link>
                      {j.address ? <a href={directionsUrl(j.address)} target="_blank" rel="noreferrer" className={buttonVariants({ size: 'sm', variant: 'secondary' })}><Navigation aria-hidden /> {t('navigate')}</a> : null}
                      {j.contact_phone_last4 ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Phone className="size-3.5" aria-hidden /> {j.contact_name} ••••{j.contact_phone_last4}</span> : null}
                    </div>
                  ) : (
                    <Link href={`/tech/jobs/${j.job_id}`} className="text-xs font-medium text-primary hover:underline">{t('viewReport')}</Link>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
      )}</TabsContent>)}
      </Tabs>
    </>
  );
}

const BUCKETS = ['today', 'upcoming', 'done'] as const;

function JobMap({ jobs }: { jobs: TechJob[] }) {
  const t = useTranslations('techJobs');
  const [sel, setSel] = useState<string | null>(jobs[0]?.job_id ?? null);
  const job = jobs.find((j) => j.job_id === sel);
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]" data-testid="job-map">
      <div className="relative aspect-[4/3] overflow-hidden rounded-xl border border-border bg-inset sm:aspect-[16/9]">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden>
          <path d="M8 20 Q 30 5, 60 12 T 92 18 L 95 90 Q 60 98, 30 92 T 5 85 Z" fill="var(--surface-2)" stroke="var(--border)" strokeWidth="0.4" />
          <path d="M20 62 L 42 50 L 52 36 L 78 28 M 42 50 L 56 64 L 48 82" fill="none" stroke="var(--border-strong)" strokeWidth="0.5" strokeDasharray="1.5 1" />
        </svg>
        <p className="absolute start-3 top-2 text-2xs text-faint">{t('mapNote')}</p>
        {jobs.map((j, i) => {
          const [x, y] = pinFor(j.address);
          const off = (i % 3) * 2.5;
          return (
            <button
              key={j.job_id}
              type="button"
              aria-pressed={sel === j.job_id}
              aria-label={t('pin', { site: j.site_name, n: i + 1 })}
              onClick={() => setSel(j.job_id)}
              className={cn('absolute grid size-7 -translate-x-1/2 -translate-y-full place-items-center rounded-full border-2 text-2xs font-bold shadow-pop outline-none focus-visible:outline-2 focus-visible:outline-ring', sel === j.job_id ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong bg-surface text-foreground')}
              style={{ left: `${x + off}%`, top: `${y + off}%` }}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
      <ol className="grid content-start gap-2">
        {jobs.map((j, i) => (
          <li key={j.job_id}>
            <button type="button" onClick={() => setSel(j.job_id)} className={cn('flex w-full items-start gap-2 rounded-lg border p-2.5 text-start text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-ring', sel === j.job_id ? 'border-brand-line bg-accent/50' : 'border-border bg-surface')}>
              <span className="tabular grid size-5 shrink-0 place-items-center rounded-full bg-surface-3 text-2xs font-bold">{i + 1}</span>
              <span className="grid min-w-0"><span className="truncate font-medium">{j.site_name}</span><span className="truncate text-xs text-muted-foreground">{j.address}</span></span>
            </button>
          </li>
        ))}
        {job?.address ? (
          <li className="flex gap-2">
            <a href={directionsUrl(job.address)} target="_blank" rel="noreferrer" className={buttonVariants({ size: 'sm' })}><Navigation aria-hidden /> {t('navigate')}</a>
            <Link href={`/tech/jobs/${job.job_id}`} className={buttonVariants({ size: 'sm', variant: 'secondary' })}>{t('open')}</Link>
          </li>
        ) : null}
      </ol>
    </div>
  );
}

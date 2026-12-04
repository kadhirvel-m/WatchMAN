'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { CheckCircle2, CircleAlert, Target, XCircle } from 'lucide-react';
import { ApiError, get, post } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import type { ResponseOf } from '@/lib/api/types';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Field } from '@/components/ds/input';
import { Breadcrumbs, PageHeader } from '@/components/ds/page';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { cn } from '@/lib/utils';
import { JobSteps } from '@/features/tech-shared/components';
import { withMeta } from '@/features/tech-shared/model';
import { useJob, useSaveSurvey, useSurvey } from '@/features/tech-shared/queries';

export type PlacementScore = ResponseOf<'/placement-scores', 'post'>;
export const PACKS: Record<'jewellery' | 'logistics', string[]> = {
  jewellery: ['jewellery.counter', 'jewellery.entrance', 'jewellery.vault', 'security.intrusion'],
  logistics: ['logistics.dock', 'logistics.packing', 'logistics.gate', 'security.intrusion'],
};
export const RESULT_TONE = { pass: 'success', warn: 'warning', fail: 'danger' } as const;
const nativeSelect = 'h-9 w-full rounded-md border border-border bg-inset px-2.5 text-[13px] text-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring';

export function PlacementScorer({ id }: { id: string }) {
  const t = useTranslations('commissioning');
  const ts = useTranslations('survey');
  const tj = useTranslations('techJobs');
  const locale = useLocale();
  const errMsg = useErrorMessage();
  const params = useSearchParams();
  const job = useJob(id);
  const survey = useSurvey(id);
  const save = useSaveSurvey(id, { silent: true });
  const siteId = job.data?.site_id ?? '';
  const cams = useQuery({ queryKey: ['tech', 'cameras', siteId], queryFn: () => get('/cameras', { query: { site_id: siteId, limit: 100 } }), enabled: !!siteId });
  const [cameraId, setCameraId] = useState<string>(params.get('camera') ?? '');
  const [pack, setPack] = useState('');
  const [history, setHistory] = useState<PlacementScore[]>([]);
  const cameras = cams.data?.items ?? [];
  const camera = cameras.find((c) => c.id === cameraId) ?? cameras[0];
  const packs = PACKS[job.data?.vertical ?? 'jewellery'];
  const activePack = pack || packs[0]!;
  const snap = useQuery({ queryKey: ['tech', 'snapshot', camera?.id], queryFn: () => get('/cameras/{id}/snapshot', { params: { id: camera?.id ?? '' } }), enabled: !!camera?.id, retry: false, gcTime: 0 });

  const score = useMutation({
    mutationFn: (override_reason?: string) => post('/placement-scores', { body: { camera_id: camera?.id ?? '', pack: activePack, ...(override_reason ? { override_reason } : {}) } }),
    onSuccess: (r) => {
      setHistory((h) => [r, ...h].slice(0, 10));
      if (survey.data) {
        const prev = ((survey.data.checklist as Record<string, unknown> | null)?.placement ?? {}) as Record<string, unknown>;
        save.mutate({ body: { checklist: withMeta(survey.data, { placement: { ...prev, [r.camera_id]: { result: r.result, pack: r.pack, override: r.override, at: r.scored_at } } }) }, label: t('placement.title') });
      }
      if (r.override) toast.success(t('placement.overridden'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (job.isPending) return <LoadingRegion><Skeleton className="mb-6 h-8 w-64" /><Skeleton className="h-80 rounded-xl" /></LoadingRegion>;
  if (job.error && !job.data) {
    if (job.error instanceof ApiError && job.error.status === 404) return <EmptyState icon={<XCircle />} title={ts('notFound')} description={ts('notFoundHint')} action={<Link href="/tech" className={buttonVariants({ size: 'sm', variant: 'secondary' })}>{tj('title')}</Link>} />;
    return <ErrorState error={job.error} onRetry={() => void job.refetch()} />;
  }
  const j = job.data;
  const cancelled = j.status === 'cancelled';
  const latest = history.find((h) => h.camera_id === camera?.id && h.pack === activePack);
  return (
    <>
      <Breadcrumbs label={ts('breadcrumb')} items={[{ label: tj('title'), href: '/tech' }, { label: j.site_name, href: `/tech/jobs/${id}` }, { label: ts('steps.placement') }]} className="mb-2" />
      <PageHeader title={t('placement.title')} description={t('placement.hint')} />
      <JobSteps jobId={id} current="placement" disabled={cancelled} />
      {cams.isPending ? <Skeleton className="h-80 rounded-xl" /> : cams.error ? <ErrorState error={cams.error} onRetry={() => void cams.refetch()} /> : cameras.length === 0 ? (
        <EmptyState icon={<Target />} title={t('cameras.none')} description={t('cameras.noneHint')} action={<Link href={`/tech/jobs/${id}/commissioning`} className={buttonVariants({ size: 'sm', variant: 'secondary' })}>{ts('steps.commissioning')}</Link>} />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Card>
            <CardHeader title={camera?.name ?? ''} description={t('placement.liveHint')} icon={<Target />} />
            <CardContent className="grid gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('placement.camera')}>{(p) => <select {...p} className={nativeSelect} value={camera?.id ?? ''} onChange={(e) => setCameraId(e.target.value)} data-testid="placement-camera">{cameras.map((c) => <option key={c.id} value={c.id ?? ''}>{c.name}</option>)}</select>}</Field>
                <Field label={t('placement.pack')}>{(p) => <select {...p} className={nativeSelect} value={activePack} onChange={(e) => setPack(e.target.value)} data-testid="placement-pack">{packs.map((k) => <option key={k} value={k}>{t(`packs.${k.replace('.', '_')}`)}</option>)}</select>}</Field>
              </div>
              <div className="relative overflow-hidden rounded-lg border border-border bg-black">
                {snap.isPending ? <Skeleton className="aspect-video w-full" /> : snap.error ? (
                  <p role="alert" className="grid aspect-video place-items-center p-4 text-center text-[13px] text-white/80">{snap.error instanceof ApiError && snap.error.status === 503 ? t('snapshot.offline') : errMsg(snap.error)}</p>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element -- short-lived signed frame URL
                  <img src={snap.data?.url} alt={t('snapshot.alt', { name: camera?.name ?? '' })} className="aspect-video w-full object-contain" />
                )}
                <svg viewBox="0 0 160 90" className="pointer-events-none absolute inset-0 size-full" aria-hidden>
                  <rect x="40" y="18" width="80" height="54" fill="none" stroke="white" strokeOpacity="0.5" strokeDasharray="3 3" strokeWidth="0.6" />
                  <line x1="80" y1="40" x2="80" y2="50" stroke="white" strokeOpacity="0.6" strokeWidth="0.5" /><line x1="75" y1="45" x2="85" y2="45" stroke="white" strokeOpacity="0.6" strokeWidth="0.5" />
                </svg>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button loading={score.isPending && !score.variables} disabled={cancelled || !camera} onClick={() => score.mutate(undefined)} data-testid="placement-score"><Target aria-hidden /> {t('placement.score')}</Button>
                <Button variant="ghost" size="sm" loading={snap.isFetching} onClick={() => void snap.refetch()}>{t('snapshot.refresh')}</Button>
              </div>
            </CardContent>
          </Card>
          <div className="grid min-w-0 content-start gap-4">
            <Card aria-live="polite">
              <CardHeader title={t('placement.result')} />
              <CardContent>
                {latest ? <ScoreResult r={latest} locale={locale} onOverride={cancelled ? undefined : (reason) => score.mutateAsync(reason).then(() => undefined)} /> : <p className="text-[13px] text-muted-foreground">{t('placement.notYet')}</p>}
              </CardContent>
            </Card>
            {history.length ? (
              <Card>
                <CardHeader title={t('placement.history')} />
                <CardContent>
                  <ul className="grid gap-1.5 text-[13px]" data-testid="placement-history">
                    {history.map((h) => (
                      <li key={`${h.camera_id}${h.scored_at}`} className="flex flex-wrap items-center gap-2">
                        <Badge size="sm" tone={RESULT_TONE[h.result]}>{t(`placement.results.${h.result}`)}</Badge>
                        <span className="min-w-0 flex-1 truncate">{h.camera_name} · {t(`packs.${h.pack.replace('.', '_')}`)}</span>
                        {h.override ? <Badge size="sm" tone="outline">{t('placement.override')}</Badge> : null}
                        <Time value={h.scored_at} mode="time" className="text-xs text-faint" />
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}

export function ScoreResult({ r, locale, onOverride }: { r: PlacementScore; locale: string; onOverride?: ((reason: string) => Promise<void> | void) | undefined }) {
  const t = useTranslations('commissioning');
  const Icon = r.result === 'pass' ? CheckCircle2 : r.result === 'warn' ? CircleAlert : XCircle;
  return (
    <div className="grid gap-3" data-testid="placement-result" data-result={r.result}>
      <p className={cn('flex items-center gap-2 text-base font-semibold', r.result === 'pass' ? 'text-success' : r.result === 'warn' ? 'text-warning' : 'text-destructive')}>
        <Icon className="size-5" aria-hidden /> {t(`placement.results.${r.result}`)}
        {r.override ? <Badge size="sm" tone="outline">{t('placement.override')}</Badge> : null}
      </p>
      {r.reasons.length ? <ul className="grid list-disc gap-1 ps-5 text-[13px]">{r.reasons.map((x, i) => <li key={i}>{pickLocale(x, locale)}</li>)}</ul> : <p className="text-[13px] text-muted-foreground">{t('placement.allGood')}</p>}
      <dl className="grid grid-cols-3 gap-2 text-center">
        {Object.entries(r.metrics).slice(0, 3).map(([k, v]) => (
          <div key={k} className="rounded-lg bg-surface-2 px-2 py-2">
            <dt className="text-2xs text-faint">{t.has(`placement.metrics.${k}`) ? t(`placement.metrics.${k}`) : k}</dt>
            <dd className="tabular text-sm font-semibold">{v}</dd>
          </div>
        ))}
      </dl>
      {r.result !== 'pass' && !r.override && onOverride ? (
        <ConfirmDialog
          trigger={<Button size="sm" variant="secondary" data-testid="placement-override">{t('placement.overrideAction')}</Button>}
          title={t('placement.overrideTitle')}
          description={t('placement.overrideBody')}
          confirmLabel={t('placement.overrideAction')}
          requireReason
          onConfirm={({ reason }) => onOverride(reason)}
        />
      ) : null}
    </div>
  );
}

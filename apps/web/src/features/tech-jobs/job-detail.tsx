'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { Ban, Copy, HardDrive, KeyRound, MapPin, Navigation, Phone, ScanEye, Server, XCircle } from 'lucide-react';
import { ApiError, get } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Breadcrumbs, PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { DefinitionList } from '@/features/dealer-shared/components';
import { directionsUrl } from '@/features/dealer-shared/model';
import { JobSteps, SpeedTest } from '@/features/tech-shared/components';
import { PRIORITY_TONE, STATUS_TONE, jobMeta, surveyItems } from '@/features/tech-shared/model';
import { useJob, useSaveSurvey, useSurvey } from '@/features/tech-shared/queries';

export function JobDetail({ id }: { id: string }) {
  const t = useTranslations('techJobs');
  const ts = useTranslations('survey');
  const tt = useTranslations('tech');
  const locale = useLocale();
  const job = useJob(id);
  const survey = useSurvey(id);
  const save = useSaveSurvey(id, { silent: true });

  if (job.isPending) return <LoadingRegion><Skeleton className="mb-6 h-8 w-64" /><div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2"><Skeleton className="h-48 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div></LoadingRegion>;
  if (job.error && !job.data) {
    if (job.error instanceof ApiError && job.error.status === 404) return <EmptyState icon={<XCircle />} title={ts('notFound')} description={ts('notFoundHint')} action={<Link href="/tech" className={buttonVariants({ size: 'sm', variant: 'secondary' })}>{t('title')}</Link>} />;
    return <ErrorState error={job.error} onRetry={() => void job.refetch()} />;
  }
  const j = job.data;
  const s = survey.data;
  const meta = jobMeta(s);
  const items = s ? surveyItems(s) : [];
  const done = items.filter((i) => i.done).length;
  const cancelled = j.status === 'cancelled';
  return (
    <>
      <Breadcrumbs label={ts('breadcrumb')} items={[{ label: t('title'), href: '/tech' }, { label: j.site_name }]} className="mb-2" />
      <PageHeader
        title={j.site_name}
        description={[j.tenant_name, tt(`kinds.${j.kind}`)].join(' · ')}
        meta={<><Badge tone={STATUS_TONE[j.status]}>{tt(`statuses.${j.status}`)}</Badge>{meta.priority !== 'normal' ? <Badge tone={PRIORITY_TONE[meta.priority]}>{t(`priority.${meta.priority}`)}</Badge> : null}</>}
        actions={j.address && !cancelled ? <a href={directionsUrl(j.address)} target="_blank" rel="noreferrer" className={buttonVariants({ size: 'sm' })}><Navigation aria-hidden /> {t('navigate')}</a> : undefined}
      />
      {cancelled ? (
        <p role="alert" data-testid="job-reassigned" className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-[13px] text-destructive"><Ban className="mt-0.5 size-4 shrink-0" aria-hidden /> <span><strong>{ts('reassigned')}</strong> {meta.cancelled?.reason ?? j.notes}</span></p>
      ) : null}
      <JobSteps jobId={id} disabled={cancelled} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={ts('visit')} icon={<MapPin />} />
          <CardContent className="grid gap-3">
            <DefinitionList items={[
              { label: ts('when'), value: typeof j.scheduled_for === 'string' ? <><Time value={j.scheduled_for} />{meta.windowMinutes ? ` · ${ts('window', { minutes: meta.windowMinutes })}` : ''}</> : null },
              { label: ts('address'), value: j.address, wide: true },
              { label: ts('contact'), value: j.contact_name ? <span className="inline-flex items-center gap-1"><Phone className="size-3.5" aria-hidden /> {j.contact_name} ••••{j.contact_phone_last4}</span> : null },
              { label: ts('progress'), value: s ? `${done}/${items.length}` : '—' },
            ]} />
            {s ? <Progress value={done} max={Math.max(1, items.length)} label={ts('progress')} /> : null}
            <p className="text-xs text-faint">{ts('contactNote')}</p>
          </CardContent>
        </Card>
        {meta.origin ? (
          <Card className="border-warning/30">
            <CardHeader title={meta.origin.type === 'recorder_health' ? ts('origin.recorderTitle') : ts('origin.qualityTitle')} icon={meta.origin.type === 'recorder_health' ? <HardDrive /> : <ScanEye />} description={ts('origin.auto')} />
            <CardContent className="text-[13px]">
              {meta.origin.type === 'recorder_health'
                ? t('origin.recorder_health', { channel: meta.origin.channel ?? '—', ticket: meta.origin.ticket ?? '—' })
                : t('origin.image_quality', { camera: meta.origin.camera ?? '—', score: meta.origin.score ?? '—', previous: meta.origin.previous ?? '—' })}
              <p className="mt-2 text-xs text-muted-foreground">{meta.origin.type === 'recorder_health' ? ts('origin.recorderFix') : ts('origin.qualityFix')}</p>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader title={ts('dvr.title')} icon={<Server />} />
            <CardContent>
              {meta.dvr ? <DefinitionList items={[{ label: ts('dvr.vendor'), value: meta.dvr.vendor }, { label: ts('dvr.model'), value: meta.dvr.model }, { label: ts('dvr.channels'), value: meta.dvr.channels }, { label: ts('dvr.host'), value: <span className="font-mono text-xs">{meta.dvr.host}</span> }]} /> : <p className="text-[13px] text-muted-foreground">{ts('dvr.unknown')}</p>}
            </CardContent>
          </Card>
        )}
        <Connector jobId={id} disabled={cancelled} />
        {!cancelled ? (
          <SpeedTest
            cameras={meta.dvr?.channels ?? meta.camerasOk ?? 4}
            initial={s?.upload_mbps != null ? { up: s.upload_mbps, jitter: s.jitter_ms ?? undefined } : undefined}
            onResult={(r) => save.mutate({ body: { upload_mbps: r.up, jitter_ms: r.jitter }, label: ts('speed.title') })}
          />
        ) : null}
      </div>
      {items.length ? (
        <Card className="mt-4">
          <CardHeader title={ts('todo')} actions={<Link href={`/tech/jobs/${id}/checklist`} className={buttonVariants({ size: 'xs', variant: 'secondary' })}>{ts('steps.checklist')}</Link>} />
          <CardContent>
            <ul className="grid gap-1.5 text-[13px]">
              {items.slice(0, 6).map((i) => <li key={i.id} className={i.done ? 'text-faint line-through' : undefined}>{pickLocale(i.label, locale)}{i.required && !i.done ? <Badge size="sm" tone="warning" className="ms-2">{ts('required')}</Badge> : null}</li>)}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}

/** Single-use WireGuard enrolment code (30 min, audited), fetched only on demand. */
function Connector({ jobId, disabled }: { jobId: string; disabled: boolean }) {
  const t = useTranslations('survey');
  const errMsg = useErrorMessage();
  const now = useNow({ updateInterval: 1000 }).getTime();
  const [show, setShow] = useState(false);
  const q = useQuery({ queryKey: ['tech', 'connector', jobId], queryFn: () => get('/technician/jobs/{id}/connector', { params: { id: jobId } }), enabled: show, staleTime: Infinity, gcTime: 0, retry: false });
  const left = q.data ? Math.max(0, Date.parse(q.data.enrollment_expires_at) - now) : 0;
  const mm = Math.floor(left / 60_000);
  const ss = String(Math.floor((left % 60_000) / 1000)).padStart(2, '0');
  return (
    <Card>
      <CardHeader title={t('connector.title')} description={t('connector.hint')} icon={<KeyRound />} actions={!show ? <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setShow(true)} data-testid="enrollment-code">{t('connector.get')}</Button> : undefined} />
      {show ? (
        <CardContent>
          {q.isPending ? <Skeleton className="h-16" /> : q.error ? (
            <p role="alert" className="text-[13px] text-destructive">{q.error instanceof ApiError && q.error.status === 409 ? t('connector.reassigned') : errMsg(q.error)}</p>
          ) : q.data ? (
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <span data-testid="enrollment-value" className="rounded-lg border border-border-strong bg-inset px-4 py-2 font-mono text-2xl tracking-[0.2em]">{q.data.enrollment_code}</span>
                <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard?.writeText(q.data.enrollment_code).then(() => toast.success(t('connector.copied'))); }}><Copy aria-hidden /> {t('connector.copy')}</Button>
              </div>
              <p className={left < 5 * 60_000 ? 'text-xs text-warning' : 'text-xs text-muted-foreground'} aria-live="off">{left > 0 ? t('connector.expires', { time: `${mm}:${ss}` }) : t('connector.expired')}</p>
              <DefinitionList items={[{ label: t('connector.endpoint'), value: <span className="font-mono text-xs">{q.data.endpoint_host}</span> }, { label: t('connector.device'), value: q.data.device_model_hint }, { label: t('connector.status'), value: t(`connector.statuses.${q.data.status}`) }]} />
              {left === 0 ? <Button size="xs" variant="secondary" onClick={() => void q.refetch()}>{t('connector.new')}</Button> : null}
            </div>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ArrowLeft, Gauge, KeyRound, MapPin, Upload } from 'lucide-react';
import { api } from '@/lib/api/client';
import { asArray, asLocalized, asNumber, asRecord, asString, bodyObject, pickLocale } from '@/lib/api/json';
import type { SiteSurvey, TechJob } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Time } from '@/components/common/time';

const STATUS_TONE: Record<TechJob['status'], 'info' | 'warning' | 'success' | 'neutral'> = { assigned: 'info', in_progress: 'warning', submitted: 'success', completed: 'success', cancelled: 'neutral' };

/** One item of site_surveys.checklist.items (jsonb). */
export interface SurveyItem {
  id: string;
  list: 'checklist' | 'install_steps';
  label: { en: string; ta?: string };
  done: boolean;
  note: string | null;
}

export function surveyItems(s: Pick<SiteSurvey, 'checklist'>): SurveyItem[] {
  return asArray(asRecord(s.checklist).items).flatMap((raw) => {
    const i = asRecord(raw);
    const id = asString(i.id);
    if (!id) return [];
    return [{ id, list: i.list === 'install_steps' ? 'install_steps' : 'checklist', label: asLocalized(i.label), done: i.done === true, note: typeof i.note === 'string' ? i.note : null }];
  });
}

export function SurveysList() {
  const t = useTranslations('tech');
  const q = useQuery({ queryKey: ['tech', 'jobs'], queryFn: api.tech.jobs, select: (p) => p.items });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={q} rows={3} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <ul className="grid gap-3 md:grid-cols-2">
            {xs.map((j) => (
              <li key={j.job_id}>
                <Link href={`/tech/surveys/${j.job_id}`} className="grid gap-2 rounded-lg border bg-surface p-4 shadow-card hover:border-primary">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{j.site_name}</span>
                    <Badge tone={STATUS_TONE[j.status]}>{t(`statuses.${j.status}`)}</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{j.tenant_name} · {t(`kinds.${j.kind}`)}</p>
                  {j.address ? <p className="flex items-center gap-1 text-sm"><MapPin className="size-4 text-muted-foreground" aria-hidden /> {j.address}</p> : null}
                  <p className="text-xs text-muted-foreground">
                    {typeof j.scheduled_for === 'string' ? <Time value={j.scheduled_for} /> : null}
                    {j.contact_name ? ` · ${j.contact_name}${j.contact_phone_last4 ? ` ••••${j.contact_phone_last4}` : ''}` : ''}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </QueryView>
    </>
  );
}

export const surveyResultSchema = z.object({
  upload_mbps: z.coerce.number().min(0, 'min').max(1000, 'max'),
  jitter_ms: z.coerce.number().min(0, 'min').max(5000, 'max'),
  cameras_ok: z.coerce.number().int('integer').min(0, 'min').max(256, 'max'),
  notes: z.string().max(2000, 'max'),
});

/** 0.6 Mbps sustained upload per analysed camera (docs/05-architecture.md §2). */
export function uploadSufficient(uploadMbps: number, cameras: number): boolean {
  return cameras > 0 && uploadMbps >= cameras * 0.6;
}

function Checklist({ survey, list, title }: { survey: SiteSurvey; list: SurveyItem['list']; title: string }) {
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const key = ['tech', 'survey', survey.id];
  const items = surveyItems(survey);
  const locked = survey.status === 'submitted' || survey.status === 'approved';
  const m = useMutation({
    mutationFn: (v: { item: SurveyItem; done: boolean }) => {
      const next = items.map((i) => (i.id === v.item.id ? { ...i, done: v.done } : i));
      return api.tech.updateSurvey(survey.id ?? '', { checklist: bodyObject({ ...asRecord(survey.checklist), items: next }) });
    },
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<SiteSurvey>(key);
      if (prev) qc.setQueryData<SiteSurvey>(key, { ...prev, checklist: bodyObject({ ...asRecord(prev.checklist), items: surveyItems(prev).map((i) => (i.id === v.item.id ? { ...i, done: v.done } : i)) }) });
      return { prev };
    },
    onError: (e, _v, ctx) => {
      qc.setQueryData(key, ctx?.prev);
      toast.error(errMsg(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['tech'] }),
  });
  const mine = items.filter((i) => i.list === list);
  if (mine.length === 0) return null;
  return (
    <Card>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent>
        <ol className="grid gap-2">
          {mine.map((i, idx) => (
            <li key={i.id}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border p-2 text-sm has-[:checked]:bg-success-bg">
                <Checkbox checked={i.done} disabled={locked} onChange={(e) => m.mutate({ item: i, done: e.target.checked })} className="size-5" />
                <span className="tabular text-muted-foreground">{idx + 1}.</span>
                <span className={i.done ? 'line-through decoration-muted-foreground/60' : undefined}>{pickLocale(i.label, locale)}</span>
              </label>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

/** Upload throughput to the gateway (POST /technician/speed-test with a ~2 MB payload). */
async function measureUploadMbps(): Promise<number> {
  const payload = 'x'.repeat(2 * 1024 * 1024);
  const started = performance.now();
  const r = await api.tech.speedTestUpload(payload);
  const seconds = (performance.now() - started) / 1000;
  const client = (r.received_bytes * 8) / Math.max(seconds, 0.001) / 1e6;
  return Math.round(Math.min(client, r.server_mbps ?? client) * 10) / 10;
}

function Results({ survey }: { survey: SiteSurvey }) {
  const t = useTranslations('tech');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  type V = z.infer<typeof surveyResultSchema>;
  const form = useForm<V>({ resolver: zodResolver(surveyResultSchema) as never, defaultValues: { upload_mbps: 0, jitter_ms: 0, cameras_ok: 0, notes: '' } });
  const e = form.formState.errors;
  const [mbps, cams] = useWatch({ control: form.control, name: ['upload_mbps', 'cameras_ok'] });
  const speed = useMutation({ mutationFn: measureUploadMbps, onSuccess: (v) => form.setValue('upload_mbps', v, { shouldDirty: true }), onError: (err) => toast.error(errMsg(err)) });
  const m = useMutation({
    mutationFn: (v: V) =>
      api.tech.updateSurvey(survey.id ?? '', {
        upload_mbps: v.upload_mbps,
        jitter_ms: v.jitter_ms,
        notes: v.notes,
        checklist: bodyObject({ ...asRecord(survey.checklist), cameras_ok: v.cameras_ok }),
        status: 'submitted',
      }),
    onSuccess: (s) => {
      qc.setQueryData(['tech', 'survey', survey.id], s);
      void qc.invalidateQueries({ queryKey: ['tech', 'jobs'] });
      toast.success(t('uploaded'));
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  if (survey.status === 'submitted' || survey.status === 'approved') {
    return (
      <Card>
        <CardHeader><CardTitle>{t('results')}</CardTitle></CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{t('uploadMbps')}</dt><dd className="tabular">{survey.upload_mbps ?? '—'}</dd>
            <dt className="text-muted-foreground">{t('jitter')}</dt><dd className="tabular">{survey.jitter_ms ?? '—'} ms</dd>
            <dt className="text-muted-foreground">{t('camerasOk')}</dt><dd className="tabular">{asNumber(asRecord(survey.checklist).cameras_ok) ?? '—'}</dd>
            <dt className="text-muted-foreground">{t('notes')}</dt><dd>{survey.notes || '—'}</dd>
            <dt className="text-muted-foreground">{t('uploadedAt')}</dt><dd><Time value={survey.completed_at ?? survey.updated_at ?? null} /></dd>
          </dl>
        </CardContent>
      </Card>
    );
  }
  const n = (k: keyof V) => (e[k] ? tv(String(e[k]?.message ?? 'number'), { n: 0, max: 1000 }) : undefined);
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>{t('uploadResults')}</CardTitle><CardDescription>{t('uploadHint')}</CardDescription></div>
        <Button size="sm" variant="outline" loading={speed.isPending} onClick={() => speed.mutate()} data-testid="speed-test"><Gauge aria-hidden /> {t('runSpeedTest')}</Button>
      </CardHeader>
      <CardContent>
        <form noValidate className="grid gap-4 sm:grid-cols-3" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={t('uploadMbps')} required error={n('upload_mbps')}><Input type="number" step="0.1" inputMode="decimal" {...form.register('upload_mbps')} /></Field>
          <Field label={t('jitterMs')} required error={n('jitter_ms')}><Input type="number" inputMode="numeric" {...form.register('jitter_ms')} /></Field>
          <Field label={t('camerasOk')} required error={n('cameras_ok')}><Input type="number" inputMode="numeric" {...form.register('cameras_ok')} /></Field>
          {Number(cams) > 0 ? (
            <p role="status" className={`sm:col-span-3 rounded-md p-2 text-sm ${uploadSufficient(Number(mbps), Number(cams)) ? 'bg-success-bg text-success' : 'bg-warning-bg text-warning'}`}>
              {uploadSufficient(Number(mbps), Number(cams)) ? t('bandwidthOk', { need: (Number(cams) * 0.6).toFixed(1) }) : t('bandwidthLow', { need: (Number(cams) * 0.6).toFixed(1) })}
            </p>
          ) : null}
          <Field label={t('notes')} className="sm:col-span-3" error={n('notes')}><Textarea rows={3} {...form.register('notes')} /></Field>
          <div className="sm:col-span-3 sm:text-end"><Button type="submit" loading={m.isPending}><Upload aria-hidden /> {t('submitResults')}</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function Connector({ jobId }: { jobId: string }) {
  const t = useTranslations('tech');
  const errMsg = useErrorMessage();
  const [show, setShow] = useState(false);
  // Single-use WireGuard enrollment code (30 min, audited) — fetched only on demand.
  const q = useQuery({ queryKey: ['tech', 'connector', jobId], queryFn: () => api.tech.connectorEnrollment(jobId), enabled: show, staleTime: Infinity, gcTime: 0, retry: false });
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>{t('connector')}</CardTitle><CardDescription>{t('connectorHint')}</CardDescription></div>
        {!show ? <Button size="sm" variant="outline" onClick={() => setShow(true)} data-testid="enrollment-code"><KeyRound aria-hidden /> {t('getCode')}</Button> : null}
      </CardHeader>
      {show ? (
        <CardContent>
          {q.isPending ? <p className="text-sm text-muted-foreground">…</p> : q.error ? <p role="alert" className="text-sm text-destructive">{errMsg(q.error)}</p> : q.data ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">{t('code')}</dt><dd className="font-mono text-lg tracking-widest">{q.data.enrollment_code}</dd>
              <dt className="text-muted-foreground">{t('endpoint')}</dt><dd className="font-mono">{q.data.endpoint_host}</dd>
              <dt className="text-muted-foreground">{t('expires')}</dt><dd><Time value={q.data.enrollment_expires_at} mode="relative" /></dd>
              <dt className="text-muted-foreground">{t('connectorStatus')}</dt><dd>{t(`connectorStatuses.${q.data.status}`)}</dd>
            </dl>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

export function SurveyDetail({ id }: { id: string }) {
  const t = useTranslations('tech');
  const job = useQuery({ queryKey: ['tech', 'job', id], queryFn: () => api.tech.job(id) });
  const survey = useQuery({ queryKey: ['tech', 'survey', id], queryFn: () => api.tech.survey(id) });
  return (
    <>
      <Link href="/tech" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <QueryView query={job} rows={5}>
        {(j) => (
          <>
            <PageHeader title={j.site_name} description={[j.tenant_name, j.address].filter(Boolean).join(' · ')} actions={<Badge tone={STATUS_TONE[j.status]}>{t(`statuses.${j.status}`)}</Badge>} />
            <QueryView query={survey} rows={4}>
              {(s) => {
                const items = surveyItems(s);
                const done = items.filter((i) => i.done).length;
                return (
                  <>
                    <p className="mb-3 text-sm text-muted-foreground">{t('progress', { done, total: items.length })}</p>
                    <div className="grid gap-5 lg:grid-cols-2">
                      <Checklist survey={s} list="checklist" title={t('healthChecklist')} />
                      <Checklist survey={s} list="install_steps" title={t('installSteps')} />
                    </div>
                    <div className="mt-5 grid gap-5 lg:grid-cols-2">
                      <Results survey={s} />
                      <Connector jobId={j.job_id} />
                    </div>
                  </>
                );
              }}
            </QueryView>
          </>
        )}
      </QueryView>
    </>
  );
}

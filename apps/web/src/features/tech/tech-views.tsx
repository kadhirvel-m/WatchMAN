'use client';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ArrowLeft, MapPin, Upload } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { ChecklistItem, SiteSurvey } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Time } from '@/components/common/time';
import { localized } from '@/lib/utils';

const STATUS_TONE: Record<SiteSurvey['status'], 'info' | 'warning' | 'success'> = { scheduled: 'info', in_progress: 'warning', completed: 'success' };

export function SurveysList() {
  const t = useTranslations('tech');
  const q = useQuery({ queryKey: ['tech', 'surveys'], queryFn: api.tech.surveys });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={q} rows={3} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <ul className="grid gap-3 md:grid-cols-2">
            {xs.map((s) => {
              const total = s.checklist.length + s.install_steps.length;
              const done = [...s.checklist, ...s.install_steps].filter((i) => i.done).length;
              return (
                <li key={s.id}>
                  <Link href={`/tech/surveys/${s.id}`} className="grid gap-2 rounded-lg border bg-surface p-4 shadow-card hover:border-primary">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{s.site_name}</span>
                      <Badge tone={STATUS_TONE[s.status]}>{t(`statuses.${s.status}`)}</Badge>
                    </div>
                    <p className="text-sm text-muted-foreground">{s.tenant_name}</p>
                    <p className="flex items-center gap-1 text-sm"><MapPin className="size-4 text-muted-foreground" aria-hidden /> {s.address}</p>
                    <p className="text-xs text-muted-foreground"><Time value={s.scheduled_at} /> · {t('progress', { done, total })}</p>
                    <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={t('progressLabel')}>
                      <div className="h-full bg-primary" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
                    </div>
                  </Link>
                </li>
              );
            })}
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

function Checklist({ survey, list, title }: { survey: SiteSurvey; list: 'checklist' | 'install_steps'; title: string }) {
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const key = ['tech', 'survey', survey.id];
  const m = useMutation({
    mutationFn: (v: { item: ChecklistItem; done: boolean }) => api.tech.updateChecklist(survey.id, { list, item_id: v.item.id, done: v.done }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<SiteSurvey>(key);
      if (prev) qc.setQueryData<SiteSurvey>(key, { ...prev, [list]: prev[list].map((i) => (i.id === v.item.id ? { ...i, done: v.done } : i)) });
      return { prev };
    },
    onError: (e, _v, ctx) => {
      qc.setQueryData(key, ctx?.prev);
      toast.error(errMsg(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['tech'] }),
  });
  if (survey[list].length === 0) return null;
  return (
    <Card>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent>
        <ol className="grid gap-2">
          {survey[list].map((i, idx) => (
            <li key={i.id}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border p-2 text-sm has-[:checked]:bg-success-bg">
                <Checkbox checked={i.done} disabled={survey.status === 'completed'} onChange={(e) => m.mutate({ item: i, done: e.target.checked })} className="size-5" />
                <span className="tabular text-muted-foreground">{idx + 1}.</span>
                <span className={i.done ? 'line-through decoration-muted-foreground/60' : undefined}>{localized(i.label, locale)}</span>
              </label>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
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
  const m = useMutation({
    mutationFn: (v: V) => api.tech.uploadResults(survey.id, v),
    onSuccess: (s) => {
      qc.setQueryData(['tech', 'survey', survey.id], s);
      void qc.invalidateQueries({ queryKey: ['tech', 'surveys'] });
      toast.success(t('uploaded'));
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  if (survey.results) {
    return (
      <Card>
        <CardHeader><CardTitle>{t('results')}</CardTitle></CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{t('uploadMbps')}</dt><dd className="tabular">{survey.results.upload_mbps}</dd>
            <dt className="text-muted-foreground">{t('jitter')}</dt><dd className="tabular">{survey.results.jitter_ms} ms</dd>
            <dt className="text-muted-foreground">{t('camerasOk')}</dt><dd className="tabular">{survey.results.cameras_ok}</dd>
            <dt className="text-muted-foreground">{t('notes')}</dt><dd>{survey.results.notes || '—'}</dd>
            <dt className="text-muted-foreground">{t('uploadedAt')}</dt><dd><Time value={survey.results.uploaded_at} /></dd>
          </dl>
        </CardContent>
      </Card>
    );
  }
  const n = (k: keyof V) => (e[k] ? tv(String(e[k]?.message ?? 'number'), { n: 0, max: 1000 }) : undefined);
  return (
    <Card>
      <CardHeader><div><CardTitle>{t('uploadResults')}</CardTitle><CardDescription>{t('uploadHint')}</CardDescription></div></CardHeader>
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

export function SurveyDetail({ id }: { id: string }) {
  const t = useTranslations('tech');
  const q = useQuery({ queryKey: ['tech', 'survey', id], queryFn: () => api.tech.survey(id) });
  return (
    <>
      <Link href="/tech" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <QueryView query={q} rows={5}>
        {(s) => (
          <>
            <PageHeader title={s.site_name} description={`${s.tenant_name} · ${s.address}`} actions={<Badge tone={STATUS_TONE[s.status]}>{t(`statuses.${s.status}`)}</Badge>} />
            <div className="grid gap-5 lg:grid-cols-2">
              <Checklist survey={s} list="checklist" title={t('healthChecklist')} />
              <Checklist survey={s} list="install_steps" title={t('installSteps', { method: t(`connections.${s.connection}`) })} />
            </div>
            <div className="mt-5"><Results survey={s} /></div>
          </>
        )}
      </QueryView>
    </>
  );
}

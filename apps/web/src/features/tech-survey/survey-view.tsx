'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Camera, ImagePlus, Lock, Server, Upload, XCircle } from 'lucide-react';
import { ApiError, get, patch, post } from '@/lib/api/client';
import type { SiteSurvey } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Field, Input, Textarea } from '@/components/ds/input';
import { Breadcrumbs, PageHeader } from '@/components/ds/page';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { cn } from '@/lib/utils';
import { DefinitionList } from '@/features/dealer-shared/components';
import { JobSteps, SpeedTest } from '@/features/tech-shared/components';
import { ETAG, STATUS_TONE, jobMeta, uploadSufficient, withMeta } from '@/features/tech-shared/model';
import { useJob, useSaveSurvey, useSurvey } from '@/features/tech-shared/queries';
import { enqueue } from '@/features/tech-shared/queue';
import { readStored, useStoredRaw } from '@/features/dealer-shared/storage';

export { uploadSufficient };
export const surveyResultSchema = z.object({
  upload_mbps: z.coerce.number().min(0, 'min').max(1000, 'max'),
  jitter_ms: z.coerce.number().min(0, 'min').max(5000, 'max'),
  cameras_ok: z.coerce.number().int('integer').min(0, 'min').max(256, 'max'),
  notes: z.string().max(2000, 'max'),
});
export const dvrSchema = z.object({
  vendor: z.enum(['hikvision', 'dahua', 'cpplus', 'prama', 'xmeye', 'uniview', 'onvif', 'generic']),
  model: z.string().trim().min(2, 'min').max(64, 'max'),
  channels: z.coerce.number().int('integer').min(1, 'channelCount').max(64, 'channelCount'),
  firmware: z.string().trim().max(64, 'max'),
  host: z.string().trim().regex(/^[A-Za-z0-9.:-]{1,253}$/, 'host'),
});
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const PHOTO_MAX = 5 * 1024 * 1024;
export function photoProblem(f: { type: string; size: number }): 'type' | 'size' | null {
  if (!PHOTO_TYPES.includes(f.type)) return 'type';
  return f.size > PHOTO_MAX ? 'size' : null;
}
const PREVIEW_KEY = (job: string) => `wm.tech.photos.${job}`;
const nativeSelect = 'h-9 w-full rounded-md border border-border bg-inset px-2.5 text-[13px] text-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring';

export function SiteSurveyView({ id }: { id: string }) {
  const t = useTranslations('survey');
  const tj = useTranslations('techJobs');
  const tt = useTranslations('tech');
  const job = useJob(id);
  const q = useSurvey(id);
  const qc = useQueryClient();
  const [conflict, setConflict] = useState<SiteSurvey | null>(null);
  const save = useSaveSurvey(id, { onConflict: (s) => setConflict(s) });

  if (q.isPending) return <LoadingRegion><Skeleton className="mb-6 h-8 w-64" /><div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2"><Skeleton className="h-56 rounded-xl" /><Skeleton className="h-56 rounded-xl" /></div></LoadingRegion>;
  if (q.error && !q.data) {
    if (q.error instanceof ApiError && q.error.status === 404) return <EmptyState icon={<XCircle />} title={t('notFound')} description={t('notFoundHint')} action={<Link href="/tech" className={buttonVariants({ size: 'sm', variant: 'secondary' })}>{tj('title')}</Link>} />;
    return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  }
  const s = q.data;
  const meta = jobMeta(s);
  const locked = s.status === 'submitted' || s.status === 'approved' || s.status === 'rejected';
  const name = job.data?.site_name ?? t('title');
  return (
    <>
      <Breadcrumbs label={t('breadcrumb')} items={[{ label: tj('title'), href: '/tech' }, { label: name, href: `/tech/jobs/${id}` }, { label: t('steps.survey') }]} className="mb-2" />
      <PageHeader title={t('title')} description={[name, job.data?.tenant_name].filter(Boolean).join(' · ')} meta={job.data ? <Badge tone={STATUS_TONE[job.data.status]}>{tt(`statuses.${job.data.status}`)}</Badge> : undefined} />
      <JobSteps jobId={id} current="survey" />
      {locked ? <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-[13px] text-muted-foreground"><Lock className="size-4" aria-hidden /> {t('locked')}</p> : null}
      {conflict ? (
        <div role="alert" data-testid="survey-conflict" className="mb-4 grid gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2.5 text-[13px] text-warning">
          <p>{t('conflict')} <Time value={conflict.updated_at ?? null} mode="relative" /></p>
          <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="secondary" onClick={() => { qc.setQueryData(['tech', 'survey', id], conflict); setConflict(null); }}>{t('useServer')}</Button>
            <Button size="xs" onClick={() => { const v = save.variables; setConflict(null); if (v) save.mutate({ ...v, force: true }); }}>{t('keepMine')}</Button>
          </div>
        </div>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
        <Photos survey={s} siteId={s.site_id ?? ''} locked={locked} />
        <DvrCapture survey={s} locked={locked} onSave={(dvr) => save.mutate({ body: { checklist: withMeta(s, { dvr }) }, label: t('dvr.title') })} pending={save.isPending} />
        <SpeedTest cameras={meta.dvr?.channels ?? 4} initial={s.upload_mbps != null ? { up: s.upload_mbps, jitter: s.jitter_ms ?? undefined } : undefined} onResult={(r) => !locked && save.mutate({ body: { upload_mbps: r.up, jitter_ms: r.jitter }, label: t('speed.title') })} />
        <Results survey={s} locked={locked} onSubmit={(v, submit) => save.mutate({ body: { upload_mbps: v.upload_mbps, jitter_ms: v.jitter_ms, notes: v.notes, checklist: withMeta(s, { cameras_ok: v.cameras_ok }), ...(submit ? { status: 'submitted' as const } : {}) }, label: submit ? t('results.submit') : t('results.title') })} pending={save.isPending} />
      </div>
    </>
  );
}

interface Preview { key: string; dataUrl?: string; name: string; at: string; queued?: boolean }
function parsePreviews(raw: string | null): Preview[] {
  try { const v = JSON.parse(raw ?? '[]') as unknown; return Array.isArray(v) ? (v as Preview[]) : []; } catch { return []; }
}
function readPreviews(job: string): Preview[] {
  return parsePreviews(readStored(PREVIEW_KEY(job)));
}

function Photos({ survey, siteId, locked }: { survey: SiteSurvey; siteId: string; locked: boolean }) {
  const t = useTranslations('survey');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const storedPreviews = useStoredRaw(PREVIEW_KEY(survey.id ?? ''));
  const [localPreviews, setPreviews] = useState<Preview[] | null>(null);
  const previews = localPreviews ?? parsePreviews(storedPreviews);
  const [error, setError] = useState<string | null>(null);
  const jobId = survey.id ?? '';
  const remember = (p: Preview) => {
    const next = [p, ...readPreviews(jobId)].slice(0, 12);
    setPreviews(next);
    try { localStorage.setItem(PREVIEW_KEY(jobId), JSON.stringify(next)); } catch {
      // Quota: keep metadata only.
      try { localStorage.setItem(PREVIEW_KEY(jobId), JSON.stringify(next.map(({ dataUrl: _d, ...x }) => x))); } catch { /* blocked */ }
    }
  };
  const up = useMutation({
    mutationFn: async (file: File) => {
      const dataUrl = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
      if (!navigator.onLine) {
        if (!enqueue({ kind: 'photo', jobId, label: file.name, dataUrl, name: file.name, type: file.type, siteId })) throw new Error(t('photos.full'));
        return { key: `queued:${file.name}`, dataUrl, name: file.name, queued: true };
      }
      const fd = new FormData();
      fd.append('site_id', siteId);
      fd.append('survey_id', jobId);
      fd.append('photo', file, file.name);
      const r = await post('/site-surveys/photos', { body: fd, timeoutMs: 60_000 });
      const fresh = await get('/site-surveys/{id}', { params: { id: jobId } });
      const saved = await patch('/site-surveys/{id}', { params: { id: jobId }, body: { photo_keys: [...(fresh.photo_keys ?? []), r.storage_key] }, headers: { 'If-Match': ETAG(fresh) } });
      qc.setQueryData(['tech', 'survey', jobId], saved);
      return { key: r.storage_key, dataUrl, name: file.name, queued: false };
    },
    onSuccess: (p) => { remember({ ...p, at: new Date().toISOString() }); toast.success(p.queued ? t('photos.queued') : t('photos.uploaded')); },
    onError: (e) => setError(errMsg(e)),
  });
  const pick = (files: FileList | null) => {
    setError(null);
    for (const f of Array.from(files ?? [])) {
      const p = photoProblem(f);
      if (p) { setError(t(`photos.${p}`, { name: f.name })); continue; }
      up.mutate(f);
    }
  };
  const keys = survey.photo_keys ?? [];
  const known = new Set(previews.map((p) => p.key));
  return (
    <Card>
      <CardHeader title={t('photos.title')} description={t('photos.hint')} icon={<Camera />} actions={!locked ? <Button size="sm" variant="secondary" loading={up.isPending} onClick={() => input.current?.click()} data-testid="photo-add"><ImagePlus aria-hidden /> {t('photos.add')}</Button> : undefined} />
      <CardContent className="grid gap-3">
        <input ref={input} type="file" accept={PHOTO_TYPES.join(',')} capture="environment" multiple className="sr-only" aria-label={t('photos.add')} data-testid="photo-input" onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        {previews.length + keys.filter((k) => !known.has(k)).length === 0 ? (
          <EmptyState compact icon={<Camera />} title={t('photos.none')} description={t('photos.noneHint')} />
        ) : (
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" data-testid="photo-grid">
            {previews.map((p) => (
              <li key={p.key} className="relative aspect-square overflow-hidden rounded-md border border-border bg-inset">
                {/* eslint-disable-next-line @next/next/no-img-element -- local data: URL preview */}
                {p.dataUrl ? <img src={p.dataUrl} alt={p.name} className="size-full object-cover" /> : <span className="grid size-full place-items-center p-1 text-center text-2xs text-faint">{p.name}</span>}
                {p.queued ? <Badge size="sm" tone="warning" className="absolute bottom-1 start-1">{t('photos.pending')}</Badge> : null}
              </li>
            ))}
            {keys.filter((k) => !known.has(k)).map((k) => (
              <li key={k} className="grid aspect-square place-items-center rounded-md border border-dashed border-border p-1 text-center text-2xs text-faint" title={k}><Camera className="size-4" aria-hidden />{t('photos.onServer')}</li>
            ))}
          </ul>
        )}
        <p className="text-xs text-faint">{t('photos.rules')}</p>
      </CardContent>
    </Card>
  );
}

function DvrCapture({ survey, locked, onSave, pending }: { survey: SiteSurvey; locked: boolean; onSave: (dvr: z.infer<typeof dvrSchema>) => void; pending: boolean }) {
  const t = useTranslations('survey');
  const tv = useTranslations('validation');
  const d = jobMeta(survey).dvr;
  type V = z.infer<typeof dvrSchema>;
  const form = useForm<V>({ resolver: zodResolver(dvrSchema) as never, defaultValues: { vendor: (dvrSchema.shape.vendor.options as readonly string[]).includes(d?.vendor ?? '') ? (d?.vendor as V['vendor']) : 'hikvision', model: d?.model ?? '', channels: d?.channels ?? 8, firmware: d?.firmware ?? '', host: d?.host ?? '' } });
  const e = form.formState.errors;
  const err = (k: keyof V) => (e[k] ? tv(String(e[k]?.message)) : undefined);
  return (
    <Card>
      <CardHeader title={t('dvr.title')} description={t('dvr.hint')} icon={<Server />} />
      <CardContent>
        <form noValidate className="grid gap-3 sm:grid-cols-2" onSubmit={form.handleSubmit(onSave)}>
          <fieldset disabled={locked} className="contents">
            <Field label={t('dvr.vendor')}>{(p) => <select {...p} className={nativeSelect} {...form.register('vendor')}>{dvrSchema.shape.vendor.options.map((v) => <option key={v} value={v}>{t(`vendors.${v}`)}</option>)}</select>}</Field>
            <Field label={t('dvr.model')} error={err('model')} hint={t('dvr.modelHint')}>{(p) => <Input {...p} placeholder="DS-7608NI-K2" {...form.register('model')} />}</Field>
            <Field label={t('dvr.channels')} error={err('channels')}>{(p) => <Input {...p} type="number" inputMode="numeric" {...form.register('channels')} />}</Field>
            <Field label={t('dvr.firmware')} error={err('firmware')}>{(p) => <Input {...p} {...form.register('firmware')} />}</Field>
            <Field label={t('dvr.host')} error={err('host')} className="sm:col-span-2">{(p) => <Input {...p} className="font-mono" inputMode="decimal" placeholder="192.168.1.64" {...form.register('host')} />}</Field>
          </fieldset>
          {!locked ? <div className="sm:col-span-2 sm:text-end"><Button size="sm" type="submit" loading={pending} data-testid="dvr-save">{t('dvr.save')}</Button></div> : null}
        </form>
      </CardContent>
    </Card>
  );
}

function Results({ survey, locked, onSubmit, pending }: { survey: SiteSurvey; locked: boolean; onSubmit: (v: z.infer<typeof surveyResultSchema>, submit: boolean) => void; pending: boolean }) {
  const t = useTranslations('survey');
  const tv = useTranslations('validation');
  type V = z.infer<typeof surveyResultSchema>;
  const meta = jobMeta(survey);
  const form = useForm<V>({ resolver: zodResolver(surveyResultSchema) as never, values: { upload_mbps: survey.upload_mbps ?? 0, jitter_ms: survey.jitter_ms ?? 0, cameras_ok: meta.camerasOk ?? 0, notes: survey.notes ?? '' } });
  const e = form.formState.errors;
  const [mbps, cams] = useWatch({ control: form.control, name: ['upload_mbps', 'cameras_ok'] });
  const n = (k: keyof V) => (e[k] ? tv(String(e[k]?.message ?? 'number')) : undefined);
  if (locked) {
    return (
      <Card>
        <CardHeader title={t('results.title')} icon={<Upload />} />
        <CardContent>
          <DefinitionList items={[{ label: t('results.upload'), value: survey.upload_mbps ?? null }, { label: t('results.jitter'), value: survey.jitter_ms != null ? `${survey.jitter_ms} ms` : null }, { label: t('results.camerasOk'), value: meta.camerasOk }, { label: t('results.submittedAt'), value: <Time value={survey.completed_at ?? survey.updated_at ?? null} /> }, { label: t('results.notes'), value: survey.notes, wide: true }]} />
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader title={t('results.title')} description={t('results.hint')} icon={<Upload />} />
      <CardContent>
        <form noValidate className="grid gap-3 sm:grid-cols-3" onSubmit={form.handleSubmit((v, e) => onSubmit(v, ((e?.nativeEvent as SubmitEvent | undefined)?.submitter as HTMLElement | null | undefined)?.dataset.final === '1'))}>
          <Field label={t('results.upload')} error={n('upload_mbps')}>{(p) => <Input {...p} type="number" step="0.1" inputMode="decimal" {...form.register('upload_mbps')} />}</Field>
          <Field label={t('results.jitter')} error={n('jitter_ms')}>{(p) => <Input {...p} type="number" inputMode="numeric" {...form.register('jitter_ms')} />}</Field>
          <Field label={t('results.camerasOk')} error={n('cameras_ok')}>{(p) => <Input {...p} type="number" inputMode="numeric" {...form.register('cameras_ok')} />}</Field>
          {Number(cams) > 0 ? (
            <p role="status" className={cn('rounded-md px-2.5 py-1.5 text-xs sm:col-span-3', uploadSufficient(Number(mbps), Number(cams)) ? 'bg-success-bg text-success' : 'bg-warning-bg text-warning')}>
              {uploadSufficient(Number(mbps), Number(cams)) ? t('speed.ok', { need: (Number(cams) * 0.6).toFixed(1) }) : t('speed.low', { need: (Number(cams) * 0.6).toFixed(1), max: Math.floor(Number(mbps) / 0.6) })}
            </p>
          ) : null}
          <Field label={t('results.notes')} error={n('notes')} className="sm:col-span-3">{(p) => <Textarea {...p} rows={3} {...form.register('notes')} />}</Field>
          <div className="flex flex-wrap justify-end gap-2 sm:col-span-3">
            <Button size="sm" variant="secondary" type="submit" loading={pending} data-final="0">{t('results.saveDraft')}</Button>
            <Button size="sm" type="submit" loading={pending} data-final="1" data-testid="survey-submit">{t('results.submit')}</Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

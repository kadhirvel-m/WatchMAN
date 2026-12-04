'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Camera, CheckCircle2, ImagePlus, Lock, ScanFace, Trash2, Upload, X } from 'lucide-react';
import { ApiError, api, get, post } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { ConfirmDialog } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useConsents, useStaffMember } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, DetailSkeleton, GatedButton, isNotImplemented } from '@/features/org-shared/ui';
import { isFaceJobPending, mergeRejections } from './face-reasons';
import { latestByPurpose } from './shared';

export const MAX_PHOTOS = 5;
const MAX_BYTES = 8 * 1024 * 1024;
const POLL_MS = 2000;
type Result = ResponseOf<'/staff/{id}/face-templates', 'post'>;
interface Photo {
  file: File;
  url: string;
}

export function FaceEnrolmentView({ id }: { id: string }) {
  const t = useTranslations('faceEnrolment');
  const errMsg = useErrorMessage();
  const staff = useStaffMember(id);
  const consents = useConsents(id);
  const gate = useWriteGate('consent:manage');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  // Object URLs are revoked when a photo is removed and on unmount (not on every list change, which would blank kept previews).
  const photosRef = useRef<Photo[]>([]);
  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);
  useEffect(() => () => photosRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);
  const removePhoto = (i: number) => {
    const p = photos[i];
    if (p) URL.revokeObjectURL(p.url);
    setPhotos(photos.filter((_, j) => j !== i));
    setResult(null);
  };

  const add = (list: FileList | null) => {
    if (!list) return;
    const next = [...photos];
    let skipped = 0;
    for (const f of Array.from(list)) {
      if (next.length >= MAX_PHOTOS || !f.type.startsWith('image/') || f.size > MAX_BYTES) {
        skipped++;
        continue;
      }
      next.push({ file: f, url: URL.createObjectURL(f) });
    }
    setPhotos(next);
    setResult(null);
    setNotice(skipped ? t('skipped', { count: skipped, max: MAX_PHOTOS }) : null);
  };

  const enrol = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      for (const p of photos) fd.append('photos', p.file, p.file.name);
      return post('/staff/{id}/face-templates', { params: { id }, body: fd });
    },
    onSuccess: (r) => {
      setResult(r);
      toast.success(t('queued', { count: r.accepted }));
    },
    onError: (err) => {
      if (isNotImplemented(err)) setUnavailable(true);
      else if (err instanceof ApiError && err.status === 409) setNotice(t('noConsent'));
      else toast.error(errMsg(err));
    },
  });
  // GET /staff/{id}/face-templates/jobs/{job_id}: vision-worker verdicts per photo; polled while queued / processing.
  const job = useQuery({
    queryKey: ['face-enrolment-job', id, result?.job_id],
    queryFn: () => get('/staff/{id}/face-templates/jobs/{job_id}', { params: { id, job_id: result!.job_id } }),
    enabled: Boolean(result?.job_id) && result?.status !== 'failed',
    refetchInterval: (q) => (isFaceJobPending(q.state.data?.status ?? 'queued') ? POLL_MS : false),
    retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 3,
  });
  const purge = useMutation({
    mutationFn: () => api.deleteFaceTemplates(id),
    onSuccess: (r) => toast.success(t('deleted', { count: r.deleted })),
    onError: (err) => toast.error(errMsg(err)),
  });

  if (!staff.data || !consents.data) {
    const err = staff.error ?? consents.error;
    return err ? <ApiErrorState error={err} onRetry={() => void (staff.refetch(), consents.refetch())} /> : <DetailSkeleton />;
  }
  const s = staff.data;
  const face = latestByPurpose(consents.data).face_attendance;
  const consented = face?.status === 'granted';
  const rejected = mergeRejections(result?.rejected, job.data?.rejected);
  const status = job.data?.status ?? result?.status;
  const finished = status === 'enrolled' || status === 'failed';

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href={`/staff/${id}`}>{s.full_name}</BackLink>
        <PageHeader title={t('title', { name: s.full_name ?? '' })} description={t('subtitle')} />
      </div>
      {!consented ? (
        <Card>
          <EmptyState
            icon={<Lock />}
            title={t('blockedTitle')}
            description={face ? t('blockedWithdrawn') : t('blockedNone')}
            action={<Link href={`/staff/${id}/consent`} className={buttonVariants({ size: 'sm' })}>{t('recordConsent')}</Link>}
          />
        </Card>
      ) : unavailable ? (
        <Card>
          <ApiErrorState error={new ApiError({ status: 501, title: 'Not implemented' })} onRetry={() => setUnavailable(false)} />
        </Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_20rem] [&>*]:min-w-0">
          <Card>
            <CardHeader title={t('photos')} description={t('photosHint', { max: MAX_PHOTOS })} actions={<Badge size="sm" tone="neutral">{photos.length}/{MAX_PHOTOS}</Badge>} />
            <CardContent className="grid gap-4">
              <div className="flex flex-wrap gap-2">
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" aria-label={t('upload')} onChange={(e) => { add(e.target.files); e.target.value = ''; }} data-testid="face-file" />
                <input ref={camRef} type="file" accept="image/*" capture="user" className="sr-only" aria-label={t('camera')} onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
                <Button variant="secondary" onClick={() => fileRef.current?.click()} disabled={photos.length >= MAX_PHOTOS}>
                  <Upload aria-hidden />
                  {t('upload')}
                </Button>
                <Button variant="secondary" onClick={() => camRef.current?.click()} disabled={photos.length >= MAX_PHOTOS}>
                  <Camera aria-hidden />
                  {t('camera')}
                </Button>
              </div>
              {notice ? <p role="alert" className="rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">{notice}</p> : null}
              {photos.length ? (
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5" aria-label={t('photos')}>
                  {photos.map((p, i) => {
                    const reason = rejected.get(i);
                    const ok = result && finished && status === 'enrolled' && !reason;
                    return (
                      <li key={p.url} className={cn('relative overflow-hidden rounded-lg border', reason ? 'border-destructive' : ok ? 'border-success' : 'border-border')}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */}
                        <img src={p.url} alt={t('photoAlt', { n: i + 1 })} className="aspect-square w-full object-cover" />
                        <IconRemove label={t('remove', { n: i + 1 })} onClick={() => removePhoto(i)} />
                        {reason ? <p className="bg-destructive px-2 py-1 text-2xs text-white" data-testid={`face-reason-${i}`}>{t(`reason.${reason}`)}</p> : ok ? <p className="flex items-center gap-1 bg-success px-2 py-1 text-2xs text-white"><CheckCircle2 className="size-3" aria-hidden />{t('accepted')}</p> : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="grid place-items-center gap-2 rounded-lg border border-dashed border-border-strong px-4 py-10 text-center text-xs text-muted-foreground">
                  <ImagePlus className="size-6 text-faint" aria-hidden />
                  {t('dropHint')}
                </div>
              )}
              <div className="flex justify-end">
                <GatedButton gate={gate} disabled={!photos.length} loading={enrol.isPending} onClick={() => enrol.mutate()} data-testid="enrol">
                  <ScanFace aria-hidden />
                  {t('submit')}
                </GatedButton>
              </div>
            </CardContent>
          </Card>
          <aside className="grid content-start gap-4">
            <Card>
              <CardHeader title={t('tipsTitle')} />
              <CardContent>
                <ul className="grid list-disc gap-1.5 ps-4 text-xs text-muted-foreground">
                  <li>{t('tip1')}</li>
                  <li>{t('tip2')}</li>
                  <li>{t('tip3')}</li>
                  <li>{t('tip4')}</li>
                </ul>
              </CardContent>
            </Card>
            {result ? (
              <Card>
                <CardHeader title={t('statusTitle')} />
                <CardContent className="grid gap-1 text-xs" role="status">
                  <p>{t('status', { accepted: job.data ? job.data.templates : result.accepted, rejected: rejected.size })}</p>
                  <p className="text-muted-foreground" data-testid="face-job-status">{t(`job.${status ?? 'queued'}`)}</p>
                  {job.data?.error ? <p className="text-destructive" data-testid="face-job-error">{t(`jobError.${job.data.error}`)}</p> : null}
                  {job.error ? <p className="text-muted-foreground">{t('jobUnknown')}</p> : null}
                </CardContent>
              </Card>
            ) : null}
            <Card>
              <CardHeader title={t('deleteTitle')} description={t('deleteHint')} />
              <CardContent>
                <GatedButton gate={gate} variant="destructive-outline" size="sm" onClick={() => setDeleting(true)}>
                  <Trash2 aria-hidden />
                  {t('delete')}
                </GatedButton>
              </CardContent>
            </Card>
          </aside>
        </div>
      )}
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={t('deleteTitle')} description={t('deleteBody')} confirmLabel={t('delete')} confirmText={s.full_name ?? undefined} onConfirm={() => purge.mutateAsync()} />
    </div>
  );
}

function IconRemove({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="absolute end-1 top-1 grid size-6 place-items-center rounded-full bg-black/60 text-white outline-none hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-ring">
      <X className="size-3.5" aria-hidden />
    </button>
  );
}

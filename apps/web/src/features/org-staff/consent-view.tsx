'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { FileCheck2, FileSignature, History, Plus, ScanFace, ShieldOff, Trash2 } from 'lucide-react';
import { api, get } from '@/lib/api/client';
import type { StaffConsent } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { DocumentButton } from '@/components/common/document-button';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Checkbox } from '@/components/ds/controls';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { useErrorMessage } from '@/components/ds/states';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { toast } from '@/components/ds/toast';
import { useConsents, useStaffMember } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, Countdown, DetailSkeleton, GatedButton, useFieldError } from '@/features/org-shared/ui';
import { deletionDue, latestByPurpose, PURPOSES, type Purpose } from './shared';

export const NOTICE_VERSION = '2026-01';
const recordSchema = z.object({
  purpose: z.enum(PURPOSES),
  method: z.enum(['signed_paper', 'e_sign', 'in_app', 'whatsapp']),
  notice_locale: z.enum(['ta', 'en']),
  notice_version: z.string().trim().min(1, 'required').max(32, 'max'),
  evidence_ref: z.string().trim().max(200, 'max'),
  confirmed: z.literal(true, { message: 'consentConfirm' }),
});
type RecordForm = z.infer<typeof recordSchema>;
const withdrawSchema = z.object({ reason: z.string().trim().min(5, 'reasonMin').max(1000, 'max') });

export function ConsentView({ id }: { id: string }) {
  const t = useTranslations('consent');
  const { can } = useMe();
  const staff = useStaffMember(id);
  const consents = useConsents(id);
  const gate = useWriteGate('consent:manage');
  const [recording, setRecording] = useState<Purpose | null>(null);
  const [withdrawing, setWithdrawing] = useState<StaffConsent | null>(null);
  const [purging, setPurging] = useState(false);
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const purge = useMutation({
    mutationFn: () => api.deleteFaceTemplates(id),
    onSuccess: (r) => toast.success(t('purged', { count: r.deleted })),
    onError: (e) => toast.error(errMsg(e)),
  });

  if (!staff.data || !consents.data) {
    const err = staff.error ?? consents.error;
    return err ? <ApiErrorState error={err} onRetry={() => void (staff.refetch(), consents.refetch())} /> : <DetailSkeleton />;
  }
  const s = staff.data;
  const latest = latestByPurpose(consents.data);
  const history = [...consents.data].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href={`/staff/${id}`}>{s.full_name}</BackLink>
        <PageHeader
          title={t('title', { name: s.full_name ?? '' })}
          description={t('subtitle')}
          actions={
            can('consent:manage') ? (
              <Link href={`/staff/${id}/face`} className={buttonVariants({ variant: 'secondary' })}>
                <ScanFace aria-hidden />
                {t('enrol')}
              </Link>
            ) : null
          }
        />
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {PURPOSES.map((p) => {
          const c = latest[p];
          const granted = c?.status === 'granted';
          const due = p === 'face_attendance' && c?.status === 'withdrawn' ? deletionDue(c) : null;
          return (
            <Card key={p} className="flex flex-col" data-testid={`consent-${p}`}>
              <CardHeader
                title={t(`purpose.${p}`)}
                description={t(`purposeHint.${p}`)}
                actions={<Badge size="sm" tone={!c ? 'neutral' : granted ? 'success' : 'warning'}>{!c ? t('status.none') : granted ? t('status.granted') : t('status.withdrawn')}</Badge>}
              />
              <CardContent className="flex flex-1 flex-col gap-3">
                {c ? (
                  <p className="text-xs text-muted-foreground">
                    {granted ? t('grantedVia', { method: t(`method.${c.method as 'e_sign'}`), version: c.notice_version ?? '—' }) : t('withdrawnReason', { reason: c.withdrawal_reason ?? '—' })}{' '}
                    <Time value={granted ? c.granted_at : c.withdrawn_at} mode="date" />
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">{t('notRecorded')}</p>
                )}
                {c && c.notice_version && c.notice_version !== NOTICE_VERSION && granted ? <p className="text-xs text-warning">{t('oldNotice', { version: NOTICE_VERSION })}</p> : null}
                {due ? (
                  <div className="grid gap-1.5 rounded-lg border border-warning/30 bg-warning-bg p-2.5 text-xs" data-testid="deletion-countdown">
                    <span className="font-medium text-warning">{t('deletionTitle')}</span>
                    <span className="text-muted-foreground">{t('deletionBody')}</span>
                    <Countdown to={due} warnHours={24} doneLabel={t('deletionOverdue')} />
                    {can('consent:manage') ? (
                      <GatedButton gate={gate} size="xs" variant="destructive-outline" className="justify-self-start" onClick={() => setPurging(true)}>
                        <Trash2 aria-hidden />
                        {t('deleteNow')}
                      </GatedButton>
                    ) : null}
                  </div>
                ) : null}
                <div className="mt-auto flex flex-wrap gap-2">
                  {c?.evidence_key ? (
                    <DocumentButton size="sm" variant="ghost" label={t('evidence')} load={() => get('/storage/signed-url', { query: { bucket: 'evidence', key: c.evidence_key ?? '' } })} />
                  ) : null}
                  {can('consent:manage') ? (
                    granted ? (
                      <GatedButton gate={gate} size="xs" variant="outline" onClick={() => setWithdrawing(c)} data-testid={`withdraw-${p}`}>
                        <ShieldOff aria-hidden />
                        {t('withdraw')}
                      </GatedButton>
                    ) : (
                      <GatedButton gate={gate} size="xs" onClick={() => setRecording(p)} data-testid={`record-${p}`}>
                        <Plus aria-hidden />
                        {t('record')}
                      </GatedButton>
                    )
                  ) : null}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader title={t('history')} icon={<History />} />
        <CardContent>
          {history.length ? (
            <Timeline label={t('history')}>
              {history.map((c, i) => (
                <TimelineItem
                  key={c.id}
                  icon={c.status === 'granted' ? <FileCheck2 /> : <ShieldOff />}
                  tone={c.status === 'granted' ? 'success' : 'warning'}
                  title={`${t(`purpose.${c.purpose as Purpose}`)} — ${c.status === 'granted' ? t('status.granted') : t('status.withdrawn')}`}
                  meta={<Time value={c.withdrawn_at ?? c.granted_at} />}
                  last={i === history.length - 1}
                >
                  <span className="text-xs text-muted-foreground">{t('historyLine', { method: t(`method.${c.method as 'e_sign'}`), version: c.notice_version ?? '—', locale: c.notice_locale === 'ta' ? 'தமிழ்' : 'English' })}</span>
                </TimelineItem>
              ))}
            </Timeline>
          ) : (
            <p className="text-xs text-faint">{t('noHistory')}</p>
          )}
        </CardContent>
      </Card>

      <RecordDialog staffId={id} purpose={recording} onClose={() => setRecording(null)} />
      <WithdrawDialog consent={withdrawing} onClose={() => setWithdrawing(null)} />
      <ConfirmDialog
        open={purging}
        onOpenChange={setPurging}
        title={t('purgeTitle')}
        description={t('purgeBody')}
        confirmLabel={t('deleteNow')}
        confirmText={t('purgePhrase')}
        onConfirm={async () => {
          await purge.mutateAsync();
          void qc.invalidateQueries({ queryKey: ['staff-consents'] });
        }}
      />
    </div>
  );
}

function RecordDialog({ staffId, purpose, onClose }: { staffId: string; purpose: Purpose | null; onClose: () => void }) {
  const t = useTranslations('consent.recordForm');
  const tm = useTranslations('consent.method');
  const tp = useTranslations('consent.purpose');
  const fe = useFieldError();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const form = useForm<RecordForm>({
    resolver: zodResolver(recordSchema),
    values: { purpose: purpose ?? 'face_attendance', method: 'signed_paper', notice_locale: 'ta', notice_version: NOTICE_VERSION, evidence_ref: '', confirmed: false as unknown as true },
  });
  const e = form.formState.errors;
  const method = useWatch({ control: form.control, name: 'method' });
  const record = useMutation({
    mutationFn: (v: RecordForm) => api.recordConsent({ staff_id: staffId, purpose: v.purpose, method: v.method, notice_locale: v.notice_locale, notice_version: v.notice_version, ...(v.evidence_ref ? { evidence_key: v.evidence_ref } : {}) }),
    onSuccess: () => {
      toast.success(t('recorded'));
      void qc.invalidateQueries({ queryKey: ['staff-consents'] });
      onClose();
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Dialog open={purpose !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('title', { purpose: purpose ? tp(purpose) : '' })} description={t('subtitle')} />
        <form noValidate onSubmit={form.handleSubmit((v) => record.mutate(v))} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('method')}>
              {(p) => (
                <Controller control={form.control} name="method" render={({ field }) => <Select id={p.id} value={field.value} onValueChange={field.onChange} options={(['signed_paper', 'e_sign', 'in_app', 'whatsapp'] as const).map((m) => ({ value: m, label: tm(m) }))} />} />
              )}
            </Field>
            <Field label={t('locale')}>
              {(p) => (
                <Controller control={form.control} name="notice_locale" render={({ field }) => <Select id={p.id} value={field.value} onValueChange={field.onChange} options={[{ value: 'ta', label: 'தமிழ்' }, { value: 'en', label: 'English' }]} />} />
              )}
            </Field>
          </div>
          <Field label={t('version')} hint={t('versionHint')} error={fe(e.notice_version)}>
            {(p) => <Input {...p} {...form.register('notice_version')} />}
          </Field>
          {method === 'signed_paper' ? (
            <Field label={t('evidence')} hint={t('evidenceHint')} error={fe(e.evidence_ref)}>
              {(p) => <Input {...p} {...form.register('evidence_ref')} placeholder={t('evidencePlaceholder')} />}
            </Field>
          ) : null}
          <Controller
            control={form.control}
            name="confirmed"
            render={({ field }) => (
              <label className="flex items-start gap-2.5 text-xs text-muted-foreground">
                <Checkbox checked={field.value === true} onCheckedChange={(c) => field.onChange(c === true)} className="mt-0.5" aria-invalid={e.confirmed ? true : undefined} />
                {t('confirm')}
              </label>
            )}
          />
          {e.confirmed ? <p role="alert" className="text-xs text-destructive">{fe(e.confirmed)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" loading={record.isPending} data-testid="save-consent">
              <FileSignature aria-hidden />
              {t('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function WithdrawDialog({ consent, onClose }: { consent: StaffConsent | null; onClose: () => void }) {
  const t = useTranslations('consent.withdrawForm');
  const tp = useTranslations('consent.purpose');
  const fe = useFieldError();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const form = useForm<{ reason: string }>({ resolver: zodResolver(withdrawSchema), defaultValues: { reason: '' } });
  const withdraw = useMutation({
    mutationFn: (v: { reason: string }) => api.withdrawConsent(consent?.id ?? '', v.reason.trim()),
    onSuccess: () => {
      toast.success(consent?.purpose === 'face_attendance' ? t('doneFace') : t('done'));
      void qc.invalidateQueries({ queryKey: ['staff-consents'] });
      form.reset();
      onClose();
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Dialog open={consent !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('title', { purpose: consent ? tp(consent.purpose as Purpose) : '' })} description={consent?.purpose === 'face_attendance' ? t('faceBody') : t('body')} />
        <form noValidate onSubmit={form.handleSubmit((v) => withdraw.mutate(v))} className="grid gap-4">
          <Field label={t('reason')} hint={t('reasonHint')} error={fe(form.formState.errors.reason)}>
            {(p) => <Textarea {...p} rows={3} {...form.register('reason')} />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" variant="destructive" loading={withdraw.isPending} data-testid="confirm-withdraw">
              {t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

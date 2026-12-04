'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Ban, BadgeCheck, Gavel, Play, ShieldCheck } from 'lucide-react';
import { ApiError, api, get, post } from '@/lib/api/client';
import type { DataRequest } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { DocumentButton } from '@/components/common/document-button';
import { Time } from '@/components/common/time';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stepper } from '@/components/ds/progress';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useDataRequest } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, Countdown, DetailList, DetailSkeleton, GatedButton, IdChip, JsonViewer, useEnumLabel, useFieldError } from '@/features/org-shared/ui';
import { isOpen, RequestStatus } from './shared';

const verifySchema = z.object({ method: z.string().trim().min(3, 'min').max(200, 'max') });
const rejectSchema = z.object({ reason: z.string().trim().min(5, 'reasonMin').max(1000, 'max') });

export function PrivacyRequestDetailView({ id }: { id: string }) {
  const t = useTranslations('dataRequests.detail');
  const typeLabel = useEnumLabel('dataRequests.type');
  const viaLabel = useEnumLabel('dataRequests.via');
  const subjectLabel = useEnumLabel('dataRequests.subject');
  const { can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const req = useDataRequest(id);
  const gate = useWriteGate('privacy:manage');
  const [verifying, setVerifying] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [holdBlock, setHoldBlock] = useState<string | null>(null);
  const done = (d: DataRequest) => {
    qc.setQueryData(['data-requests', id], d);
    void qc.invalidateQueries({ queryKey: ['data-requests', 'list'] });
  };
  const execute = useMutation({
    mutationFn: () => post('/data-requests/{id}/execute', { params: { id } }),
    onSuccess: (d) => {
      done(d);
      setHoldBlock(null);
      toast.success(t('executed'));
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && (e.problem as { code?: string }).code === 'data_request.legal_hold') setHoldBlock(e.message);
      else if (e instanceof ApiError && e.status === 409 && /legal hold/i.test(e.message)) setHoldBlock(e.message);
      else toast.error(errMsg(e));
    },
  });

  if (!req.data) return req.isPending ? <DetailSkeleton /> : <ApiErrorState error={req.error} onRetry={() => void req.refetch()} />;
  const d = req.data;
  const rejected = d.status === 'rejected';
  const step = rejected ? 1 : d.status === 'received' ? 0 : d.status === 'verified' ? 1 : 3;
  const canAct = can('privacy:manage') && isOpen(d.status);
  const destructive = d.request_type === 'erasure';

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/privacy">{t('back')}</BackLink>
        <PageHeader
          title={`${typeLabel(d.request_type)} — ${d.subject_name ?? '—'}`}
          description={t('subtitle')}
          meta={<span className="flex items-center gap-2"><RequestStatus status={d.status} />{isOpen(d.status) ? <Countdown to={d.due_at} warnHours={7 * 24} /> : null}</span>}
          actions={
            canAct ? (
              <>
                <GatedButton gate={gate} variant="ghost" onClick={() => setRejecting(true)}>
                  <Ban aria-hidden />
                  {t('reject')}
                </GatedButton>
                {d.status === 'received' ? (
                  <GatedButton gate={gate} onClick={() => setVerifying(true)} data-testid="verify">
                    <ShieldCheck aria-hidden />
                    {t('verify')}
                  </GatedButton>
                ) : (
                  <GatedButton gate={gate} variant={destructive ? 'destructive' : 'primary'} onClick={() => setExecuting(true)} data-testid="execute">
                    <Play aria-hidden />
                    {t(`execute.${destructive ? 'erasure' : 'other'}`)}
                  </GatedButton>
                )}
              </>
            ) : null
          }
        />
      </div>
      {holdBlock ? (
        <div role="alert" className="flex flex-wrap items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="hold-block">
          <Gavel className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1"><span className="font-semibold">{t('holdTitle')}</span> {t('holdBody')} <span className="text-muted-foreground">({holdBlock})</span></span>
          <Link href="/legal-holds" className="font-medium underline">{t('holdLink')}</Link>
        </div>
      ) : null}

      <Card>
        <CardContent className="py-4">
          <Stepper
            label={t('progress')}
            current={step}
            steps={[
              { id: 'received', label: t('step.received'), description: <Time value={d.created_at} mode="date" /> },
              { id: 'verified', label: rejected ? t('step.rejected') : t('step.verified'), description: rejected ? <Time value={d.completed_at} mode="date" /> : d.verified_at ? <Time value={d.verified_at} mode="date" /> : undefined },
              { id: 'processed', label: t('step.processed'), description: d.completed_at && !rejected ? <Time value={d.completed_at} mode="date" /> : undefined },
              { id: 'certificate', label: t('step.certificate') },
            ]}
          />
        </CardContent>
      </Card>

      <div className="grid gap-5 lg:grid-cols-[1fr_22rem] [&>*]:min-w-0">
        <div className="grid content-start gap-5">
          <Card>
            <CardHeader title={t('request')} />
            <CardContent className="grid gap-4">
              <DetailList
                cols={2}
                items={[
                  { label: t('type'), value: typeLabel(d.request_type) },
                  { label: t('subjectType'), value: subjectLabel(d.subject_type) },
                  { label: t('via'), value: viaLabel(d.received_via) },
                  { label: t('phone'), value: d.subject_phone_masked ?? '—' },
                  { label: t('received'), value: <Time value={d.created_at} /> },
                  { label: t('due'), value: <Time value={d.due_at} mode="date" /> },
                  d.subject_staff_id ? { label: t('staff'), value: <Link href={`/staff/${d.subject_staff_id}`} className="text-primary hover:underline">{t('openStaff')}</Link> } : null,
                  { label: t('id'), value: <IdChip value={d.id} /> },
                ]}
              />
              {d.description ? <p className="whitespace-pre-wrap rounded-lg bg-surface-2 p-3 text-[13px]">{d.description}</p> : null}
            </CardContent>
          </Card>
          {d.result ? (
            <Card>
              <CardHeader title={t('result')} description={t('resultHint')} />
              <CardContent>
                <JsonViewer value={d.result} label={t('result')} />
              </CardContent>
            </Card>
          ) : null}
        </div>
        <aside className="grid content-start gap-5">
          <Card>
            <CardHeader title={t('verification')} />
            <CardContent>
              {d.verified_at ? (
                <DetailList items={[{ label: t('method'), value: d.verification_method }, { label: t('verifiedAt'), value: <Time value={d.verified_at} /> }]} />
              ) : (
                <p className="text-xs text-muted-foreground">{rejected ? t('rejectedReason', { reason: d.rejection_reason ?? '—' }) : t('notVerified')}</p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('certificate')} icon={<BadgeCheck />} />
            <CardContent className="grid gap-3">
              {d.status === 'completed' ? (
                <>
                  <p className="text-xs text-muted-foreground">{t('certificateHint')}</p>
                  {d.certificate_sha256 ? <p className="break-all font-mono text-2xs text-faint">sha256 {d.certificate_sha256}</p> : null}
                  <DocumentButton label={t('download')} load={() => api.dataRequestCertificate(id)} data-testid="certificate" />
                  {d.export_storage_key ? <DocumentButton variant="ghost" label={t('export')} load={() => get('/storage/signed-url', { query: { bucket: 'exports', key: d.export_storage_key ?? '' } })} /> : null}
                </>
              ) : (
                <p className="text-xs text-faint">{t('certificatePending')}</p>
              )}
            </CardContent>
          </Card>
        </aside>
      </div>

      <ReasonDialog
        open={verifying}
        onOpenChange={setVerifying}
        title={t('verifyTitle')}
        description={t('verifyBody')}
        label={t('method')}
        hint={t('methodHint')}
        submit={t('verify')}
        schema={verifySchema}
        field="method"
        onSubmit={async (v) => {
          const r = await post('/data-requests/{id}/verify', { params: { id }, body: { method: v } });
          done(r);
          toast.success(t('verified'));
        }}
      />
      <ReasonDialog
        open={rejecting}
        onOpenChange={setRejecting}
        title={t('rejectTitle')}
        description={t('rejectBody')}
        label={t('reason')}
        hint={t('reasonHint')}
        submit={t('reject')}
        schema={rejectSchema}
        field="reason"
        textarea
        onSubmit={async (v) => {
          const r = await post('/data-requests/{id}/reject', { params: { id }, body: { reason: v } });
          done(r);
          toast.success(t('rejected'));
        }}
      />
      <ConfirmDialog
        open={executing}
        onOpenChange={setExecuting}
        title={destructive ? t('eraseTitle') : t('runTitle')}
        description={destructive ? t('eraseBody', { name: d.subject_name ?? '' }) : t('runBody')}
        confirmLabel={t(`execute.${destructive ? 'erasure' : 'other'}`)}
        confirmText={destructive ? t('erasePhrase') : undefined}
        tone={destructive ? 'danger' : 'default'}
        onConfirm={async () => {
          await execute.mutateAsync().catch(() => undefined);
        }}
      />
    </div>
  );
}

function ReasonDialog({ open, onOpenChange, title, description, label, hint, submit, schema, field, textarea, onSubmit }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  label: string;
  hint: string;
  submit: string;
  schema: z.ZodObject<Record<string, z.ZodString>>;
  field: string;
  textarea?: boolean;
  onSubmit: (v: string) => Promise<void>;
}) {
  const t = useTranslations('dataRequests.detail');
  const fe = useFieldError();
  const errMsg = useErrorMessage();
  const form = useForm<Record<string, string>>({ resolver: zodResolver(schema), defaultValues: { [field]: '' } });
  const m = useMutation({
    mutationFn: (v: Record<string, string>) => onSubmit((v[field] ?? '').trim()),
    onSuccess: () => {
      form.reset();
      onOpenChange(false);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader title={title} description={description} />
        <form noValidate onSubmit={form.handleSubmit((v) => m.mutate(v))} className="grid gap-4">
          <Field label={label} hint={hint} error={fe(form.formState.errors[field])}>
            {(p) => (textarea ? <Textarea {...p} rows={3} {...form.register(field)} /> : <Input {...p} {...form.register(field)} />)}
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button type="submit" loading={m.isPending}>{submit}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

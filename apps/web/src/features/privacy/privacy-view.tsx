'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { FilePlus2 } from 'lucide-react';
import { api, resourceUrl } from '@/lib/api/client';
import type { RetentionPolicy } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';

export const dataRequestSchema = z
  .object({
    kind: z.enum(['export', 'delete']),
    subject: z.string().trim().min(3, 'min').max(120, 'max'),
    subject_contact: z.string().trim().min(5, 'min').max(120, 'max'),
    confirm: z.string(),
  })
  .refine((v) => v.kind !== 'delete' || v.confirm.trim().toUpperCase() === 'DELETE', { path: ['confirm'], message: 'phrase' });

export function retentionSchema(maxClips: number) {
  return z.object({
    clips_days: z.coerce.number().int('integer').min(1, 'min').max(maxClips, 'exceedsPlan'),
    snapshots_days: z.coerce.number().int('integer').min(1, 'min').max(365, 'max'),
    events_days: z.coerce.number().int('integer').min(30, 'min').max(730, 'max'),
    audit_days: z.coerce.number().int('integer').min(365, 'min').max(3650, 'max'),
  });
}

function NewRequest() {
  const t = useTranslations('privacy');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [open, setOpen] = useState(false);
  type V = z.infer<typeof dataRequestSchema>;
  const form = useForm<V>({ resolver: zodResolver(dataRequestSchema), defaultValues: { kind: 'export', subject: '', subject_contact: '', confirm: '' } });
  const kind = useWatch({ control: form.control, name: 'kind' });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) => api.createDataRequest({ kind: v.kind, subject: v.subject, subject_contact: v.subject_contact }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['data-requests'] });
      toast.success(t('requestCreated'));
      form.reset();
      setOpen(false);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button><FilePlus2 aria-hidden /> {t('newRequest')}</Button></DialogTrigger>
      <DialogContent title={t('newRequest')} description={t('newRequestHint')} closeLabel={tc('close')}>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={t('kind')}>
            <Select {...form.register('kind')}>
              <option value="export">{t('kinds.export')}</option>
              <option value="delete">{t('kinds.delete')}</option>
            </Select>
          </Field>
          <Field label={t('subject')} required error={e.subject ? tv(e.subject.message ?? 'required', { n: 3 }) : undefined}><Input {...form.register('subject')} /></Field>
          <Field label={t('contact')} required error={e.subject_contact ? tv(e.subject_contact.message ?? 'required', { n: 5 }) : undefined} description={t('contactHint')}><Input {...form.register('subject_contact')} /></Field>
          {kind === 'delete' ? (
            <>
              <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{t('deleteWarning')}</p>
              <Field label={t('typeDelete')} required error={e.confirm ? tv('phrase') : undefined}><Input {...form.register('confirm')} autoComplete="off" /></Field>
            </>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{tc('cancel')}</Button>
            <Button type="submit" variant={kind === 'delete' ? 'destructive' : 'default'} loading={m.isPending}>{t('submit')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RetentionForm({ initial, canWrite }: { initial: RetentionPolicy; canWrite: boolean }) {
  const t = useTranslations('privacy');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const schema = retentionSchema(initial.max_clips_days);
  type V = z.infer<typeof schema>;
  const form = useForm<V>({ resolver: zodResolver(schema) as never, defaultValues: initial });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) => api.saveRetention(v),
    onSuccess: (r) => {
      qc.setQueryData(['retention'], r);
      form.reset(r);
      toast.success(t('retentionSaved'));
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const err = (k: keyof V, n?: number) => (e[k] ? tv(e[k]?.message ?? 'number', { n: n ?? 0, max: initial.max_clips_days }) : undefined);
  return (
    <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
      <fieldset disabled={!canWrite} className="contents">
        <Field label={t('clipsDays')} error={err('clips_days', 1)} description={t('maxForPlan', { n: initial.max_clips_days })}><Input type="number" {...form.register('clips_days')} /></Field>
        <Field label={t('snapshotsDays')} error={err('snapshots_days', 1)}><Input type="number" {...form.register('snapshots_days')} /></Field>
        <Field label={t('eventsDays')} error={err('events_days', 30)}><Input type="number" {...form.register('events_days')} /></Field>
        <Field label={t('auditDays')} error={err('audit_days', 365)} description={t('auditHint')}><Input type="number" {...form.register('audit_days')} /></Field>
      </fieldset>
      {canWrite ? <div className="sm:col-span-2 sm:text-end"><Button type="submit" loading={m.isPending} disabled={!form.formState.isDirty}>{tc('save')}</Button></div> : null}
    </form>
  );
}

export function PrivacyView() {
  const t = useTranslations('privacy');
  const { can } = useMe();
  const reqs = useQuery({ queryKey: ['data-requests'], queryFn: api.dataRequests });
  const ret = useQuery({ queryKey: ['retention'], queryFn: api.retention });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={can('privacy:manage') ? <NewRequest /> : null} />
      <div className="grid gap-5">
        <Card>
          <CardHeader><div><CardTitle>{t('requests')}</CardTitle><CardDescription>{t('requestsHint')}</CardDescription></div></CardHeader>
          <CardContent>
            <QueryView query={reqs} rows={3} empty={<EmptyState title={t('noRequests')} />}>
              {(list) => (
                <Table label={t('requests')}>
                  <THead><TR><TH>{t('kind')}</TH><TH>{t('subject')}</TH><TH>{t('status')}</TH><TH>{t('received')}</TH><TH>{t('due')}</TH><TH>{t('certificate')}</TH></TR></THead>
                  <TBody>
                    {list.map((r) => (
                      <TR key={r.id}>
                        <TD><Badge tone={r.kind === 'delete' ? 'danger' : 'info'}>{t(`kinds.${r.kind}`)}</Badge></TD>
                        <TD>{r.subject}</TD>
                        <TD><Badge tone={r.status === 'completed' ? 'success' : r.status === 'rejected' ? 'danger' : r.status === 'legal_hold' ? 'warning' : 'neutral'}>{t(`statuses.${r.status}`)}</Badge></TD>
                        <TD><Time value={r.created_at} mode="date" /></TD>
                        <TD><Time value={r.due_at} mode="date" /></TD>
                        <TD>{resourceUrl(r.certificate_path) ? <a className="text-primary underline" href={resourceUrl(r.certificate_path)!} download>{t('download')}</a> : '—'}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )}
            </QueryView>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><div><CardTitle>{t('retention')}</CardTitle><CardDescription>{t('retentionHint')}</CardDescription></div></CardHeader>
          <CardContent>
            <QueryView query={ret} rows={2}>{(r) => <RetentionForm initial={r} canWrite={can('privacy:manage')} />}</QueryView>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

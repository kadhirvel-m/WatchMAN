'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { FilePlus2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { RetentionPolicy } from '@/lib/api/types';
import { normaliseIndianPhone } from '@/lib/validation/auth';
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
import { DocumentButton } from '@/components/common/document-button';

export const dataRequestSchema = z
  .object({
    kind: z.enum(['access', 'export', 'correction', 'erasure']),
    subject_type: z.enum(['staff', 'user', 'visitor', 'contact']),
    subject: z.string().trim().min(3, 'min').max(120, 'max'),
    subject_contact: z.string().trim().refine((v) => v === '' || normaliseIndianPhone(v) !== null, 'phone'),
    confirm: z.string(),
  })
  .refine((v) => v.kind !== 'erasure' || v.confirm.trim().toUpperCase() === 'DELETE', { path: ['confirm'], message: 'phrase' });

/** Editable retention classes and their bounds (days). */
export const RETENTION_LIMITS = { clips: [1, 365], events: [30, 730], alerts: [30, 1825], audit_logs: [365, 3650] } as const;
type RetentionClass = keyof typeof RETENTION_LIMITS;
export function retentionSchema(maxClips: number) {
  return z.object({
    clips: z.coerce.number().int('integer').min(1, 'min').max(maxClips, 'exceedsPlan'),
    events: z.coerce.number().int('integer').min(30, 'min').max(730, 'max'),
    alerts: z.coerce.number().int('integer').min(30, 'min').max(1825, 'max'),
    audit_logs: z.coerce.number().int('integer').min(365, 'min').max(3650, 'max'),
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
  const form = useForm<V>({ resolver: zodResolver(dataRequestSchema), defaultValues: { kind: 'export', subject_type: 'visitor', subject: '', subject_contact: '', confirm: '' } });
  const kind = useWatch({ control: form.control, name: 'kind' });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) =>
      api.createDataRequest({ request_type: v.kind, subject_type: v.subject_type, subject_name: v.subject.trim(), received_via: 'web', ...(v.subject_contact ? { subject_phone_e164: normaliseIndianPhone(v.subject_contact) ?? undefined } : {}) }),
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
              {(['access', 'export', 'correction', 'erasure'] as const).map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('subjectType')}>
            <Select {...form.register('subject_type')}>
              {(['visitor', 'staff', 'user', 'contact'] as const).map((k) => <option key={k} value={k}>{t(`subjectTypes.${k}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('subject')} required error={e.subject ? tv(e.subject.message ?? 'required', { n: 3 }) : undefined}><Input {...form.register('subject')} /></Field>
          <Field label={t('contact')} required error={e.subject_contact ? tv('phone') : undefined} description={t('contactHint')}><Input {...form.register('subject_contact')} /></Field>
          {kind === 'erasure' ? (
            <>
              <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{t('deleteWarning')}</p>
              <Field label={t('typeDelete')} required error={e.confirm ? tv('phrase') : undefined}><Input {...form.register('confirm')} autoComplete="off" /></Field>
            </>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{tc('cancel')}</Button>
            <Button type="submit" variant={kind === 'erasure' ? 'destructive' : 'default'} loading={m.isPending}>{t('submit')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RetentionForm({ policies, maxClips, canWrite }: { policies: RetentionPolicy[]; maxClips: number; canWrite: boolean }) {
  const t = useTranslations('privacy');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const schema = retentionSchema(maxClips);
  type V = z.infer<typeof schema>;
  const byClass = (c: RetentionClass) => policies.find((p) => p.data_class === c);
  const initial = Object.fromEntries((Object.keys(RETENTION_LIMITS) as RetentionClass[]).map((c) => [c, byClass(c)?.retention_days ?? RETENTION_LIMITS[c][0]])) as V;
  const form = useForm<V>({ resolver: zodResolver(schema) as never, defaultValues: initial });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: async (v: V) => {
      for (const c of Object.keys(RETENTION_LIMITS) as RetentionClass[]) {
        if (v[c] === initial[c]) continue;
        const p = byClass(c);
        if (p?.id) await api.updateRetentionPolicy(p.id, { retention_days: v[c] });
        else await api.createRetentionPolicy({ data_class: c, retention_days: v[c], action: 'delete', enabled: true });
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['retention'] });
      toast.success(t('retentionSaved'));
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const err = (k: RetentionClass) => (e[k] ? tv(e[k]?.message ?? 'number', { n: k === 'clips' ? 1 : RETENTION_LIMITS[k][0], max: maxClips }) : undefined);
  return (
    <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
      <fieldset disabled={!canWrite} className="contents">
        <Field label={t('clipsDays')} error={err('clips')} description={t('maxForPlan', { n: maxClips })}><Input type="number" {...form.register('clips')} /></Field>
        <Field label={t('alertsDays')} error={err('alerts')}><Input type="number" {...form.register('alerts')} /></Field>
        <Field label={t('eventsDays')} error={err('events')}><Input type="number" {...form.register('events')} /></Field>
        <Field label={t('auditDays')} error={err('audit_logs')} description={t('auditHint')}><Input type="number" {...form.register('audit_logs')} /></Field>
      </fieldset>
      {canWrite ? <div className="sm:col-span-2 sm:text-end"><Button type="submit" loading={m.isPending} disabled={!form.formState.isDirty}>{tc('save')}</Button></div> : null}
    </form>
  );
}

export function PrivacyView() {
  const t = useTranslations('privacy');
  const { can } = useMe();
  const reqs = useQuery({ queryKey: ['data-requests'], queryFn: () => api.dataRequests(), select: (p) => p.items });
  const ret = useQuery({
    queryKey: ['retention'],
    queryFn: async () => {
      const [policies, subs] = await Promise.all([api.retentionPolicies(), can('billing:read') ? api.subscriptions() : Promise.resolve(null)]);
      // Clip retention cannot exceed the plan's tier (subscriptions.retention_days).
      return { policies: policies.items, maxClips: subs?.items[0]?.retention_days ?? 30 };
    },
  });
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
                        <TD><Badge tone={r.request_type === 'erasure' ? 'danger' : 'info'}>{t.has(`kinds.${r.request_type}`) ? t(`kinds.${r.request_type}`) : r.request_type}</Badge></TD>
                        <TD>{r.subject_name ?? (r.subject_phone_e164 ? `••••${r.subject_phone_e164.slice(-4)}` : '—')}</TD>
                        <TD><Badge tone={r.status === 'completed' ? 'success' : r.status === 'rejected' ? 'danger' : r.status === 'legal_hold' ? 'warning' : 'neutral'}>{t.has(`statuses.${r.status}`) ? t(`statuses.${r.status}`) : r.status}</Badge></TD>
                        <TD><Time value={r.created_at ?? null} mode="date" /></TD>
                        <TD><Time value={r.due_at ?? null} mode="date" /></TD>
                        <TD className="font-mono text-xs">
                          {r.certificate_sha256 ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <span>{`${r.certificate_sha256.slice(0, 12)}…`}</span>
                              {r.status === 'completed' ? <DocumentButton label={t('downloadCertificate')} load={() => api.dataRequestCertificate(r.id ?? '')} data-testid="certificate-pdf" /> : null}
                            </div>
                          ) : '—'}
                        </TD>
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
            {can('admin:retention') ? null : <p className="mb-3 text-sm text-muted-foreground" role="note">{t('retentionPlatformOnly')}</p>}
            <QueryView query={ret} rows={2}>{(r) => <RetentionForm policies={r.policies} maxClips={r.maxClips} canWrite={can('admin:retention')} />}</QueryView>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

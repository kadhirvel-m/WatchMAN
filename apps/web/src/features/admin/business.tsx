'use client';
import { useDeferredValue, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Eye, IndianRupee, Pencil, Plus, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api/client';
import { MANUAL_PAYMENT_METHODS, TENANT_STATUS_CHOICES, type Dealer, type Invoice, type Plan, type Tenant } from '@/lib/api/types';
import { asRecord, asString, pickLocale } from '@/lib/api/json';
import { InvoiceStatus } from '@/features/billing/billing-view';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { normaliseIndianPhone } from '@/lib/validation/auth';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { formatPaise } from '@/lib/utils';
import { DocumentButton } from '@/components/common/document-button';

const TENANT_STATUSES = ['active', 'shadow', 'grace', 'read_only', 'paused', 'cancelled'] as const;
const STATUS_TONE: Record<string, 'success' | 'info' | 'warning' | 'danger' | 'neutral'> = { active: 'success', shadow: 'info', grace: 'warning', read_only: 'warning', paused: 'danger', cancelled: 'neutral' };

export const tenantStatusSchema = z.object({ status: z.enum(TENANT_STATUS_CHOICES), reason: z.string().trim().min(3, 'min').max(1000, 'max') });

/** Super admin: set a tenant active / suspended / read-only / closed with a reason (PATCH /tenants/{id}/status, audited). */
function TenantStatusDialog({ tenant }: { tenant: Tenant }) {
  const t = useTranslations('admin.tenants');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [open, setOpen] = useState(false);
  type V = z.infer<typeof tenantStatusSchema>;
  const current = tenant.status === 'paused' ? 'suspended' : tenant.status === 'cancelled' ? 'closed' : tenant.status === 'read_only' ? 'read_only' : 'active';
  const form = useForm<V>({ resolver: zodResolver(tenantStatusSchema) as never, defaultValues: { status: current === 'active' ? 'suspended' : 'active', reason: '' } });
  const m = useMutation({
    mutationFn: (v: V) => api.admin.setTenantStatus(tenant.id ?? '', v),
    onSuccess: (x) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'tenants'] });
      toast.success(t('statusChanged', { name: x.name ?? '', status: t.has(`statuses.${x.status}`) ? t(`statuses.${x.status}`) : (x.status ?? '') }));
      setOpen(false);
      form.reset();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const e = form.formState.errors;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} aria-label={t('changeStatusFor', { name: tenant.name ?? '' })} data-testid="tenant-status">
        <ShieldAlert aria-hidden />
      </Button>
      <DialogContent title={t('changeStatusFor', { name: tenant.name ?? '' })} description={t('changeStatusHint')} closeLabel={tc('close')}>
        <form noValidate className="grid gap-3" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={tc('status')} required>
            <Select {...form.register('status')}>
              {TENANT_STATUS_CHOICES.map((s) => <option key={s} value={s}>{t(`statusChoices.${s}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('statusReason')} required error={e.reason ? tv(e.reason.message ?? 'min', { n: 3, max: 1000 }) : undefined} description={t('statusReasonHint')}>
            <Textarea rows={3} {...form.register('reason')} />
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{tc('cancel')}</Button>
            <Button type="submit" variant="destructive" loading={m.isPending} data-testid="tenant-status-save">{t('applyStatus')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Tenants list. Status follows billing (grace → read-only → paused); a super admin may override it with a reason. */
export function TenantsAdmin() {
  const t = useTranslations('admin.tenants');
  const tc = useTranslations('common');
  const locale = useLocale();
  const { can } = useMe();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const dq = useDeferredValue(q);
  const list = useQuery({ queryKey: ['admin', 'tenants', dq, status], queryFn: () => api.admin.tenants({ ...(dq ? { q: dq } : {}), ...(status ? { status } : {}) }), select: (p) => p.items });
  const subs = useQuery({ queryKey: ['admin', 'subscriptions'], queryFn: api.subscriptions, select: (p) => p.items });
  const plans = useQuery({ queryKey: ['admin', 'plans'], queryFn: api.admin.plans, select: (p) => p.items });
  const subOf = (tenantId: string | null | undefined) => subs.data?.find((x) => x.tenant_id === tenantId && x.status !== 'cancelled');
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 flex flex-wrap gap-3" role="search">
        <div className="grid min-w-64 flex-1 gap-1">
          <Label htmlFor="ten-q">{tc('search')}</Label>
          <Input id="ten-q" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="ten-s">{tc('status')}</Label>
          <Select id="ten-s" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{tc('all')}</option>
            {TENANT_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
          </Select>
        </div>
      </div>
      <QueryView query={list} rows={5} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <Table label={t('title')}>
            <THead><TR><TH>{t('name')}</TH><TH>{t('vertical')}</TH><TH>{t('plan')}</TH><TH className="text-end">{t('cameras')}</TH><TH className="text-end">{t('mrr')}</TH><TH>{tc('status')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
            <TBody>
              {xs.map((x) => {
                const sub = subOf(x.id);
                const plan = plans.data?.find((p) => p.id === sub?.plan_id);
                const st = x.status ?? 'active';
                return (
                  <TR key={x.id}>
                    <TD><span className="font-medium">{x.name}</span><span className="block text-xs text-muted-foreground">{asString(asRecord(x.settings).city) || x.slug} · <Time value={x.created_at ?? null} mode="date" /></span></TD>
                    <TD>{t.has(`verticals.${x.vertical}`) ? t(`verticals.${x.vertical}`) : x.vertical}</TD>
                    <TD>{plan ? pickLocale(plan.name, locale) : '—'}</TD>
                    <TD className="tabular text-end">{sub?.quantity ?? '—'}</TD>
                    <TD className="tabular text-end">{plan && sub ? formatPaise((plan.price_paise ?? 0) * (sub.quantity ?? 0), locale) : '—'}</TD>
                    <TD>
                      <Badge tone={STATUS_TONE[st] ?? 'neutral'}>{t.has(`statuses.${st}`) ? t(`statuses.${st}`) : st}</Badge>
                      {x.grace_until ? <span className="block text-xs text-muted-foreground"><Time value={x.grace_until} mode="date" /></span> : null}
                      {x.status_override && x.status_reason ? <span className="block max-w-56 truncate text-xs text-muted-foreground" title={x.status_reason}>{t('manualStatus', { reason: x.status_reason })}</span> : null}
                    </TD>
                    <TD>
                      <div className="flex justify-end gap-1">
                        {can('admin:tenant_status') ? <TenantStatusDialog tenant={x} /> : null}
                        {can('admin:impersonate') ? (
                          <Button size="sm" variant="ghost" asChild>
                            <Link href={`/admin/view-as?tenant=${x.id}`} aria-label={t('viewAsTenant', { name: x.name ?? '' })}><Eye aria-hidden /></Link>
                          </Button>
                        ) : null}
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}

const dealerSchema = z.object({
  name: z.string().trim().min(2, 'min').max(80, 'max'),
  phone: z.string().trim().refine((v) => v === '' || normaliseIndianPhone(v) !== null, 'phone'),
  commission_pct: z.coerce.number().min(0, 'min').max(40, 'max'),
  status: z.enum(['active', 'suspended', 'terminated']),
});

function DealerDialog({ dealer, onClose }: { dealer: Dealer | null; onClose: () => void }) {
  const t = useTranslations('admin.dealers');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  type V = z.infer<typeof dealerSchema>;
  const status = dealer?.status === 'suspended' || dealer?.status === 'terminated' ? dealer.status : 'active';
  const form = useForm<V>({
    resolver: zodResolver(dealerSchema) as never,
    defaultValues: dealer ? { name: dealer.name ?? '', phone: dealer.contact_phone_e164 ?? '', commission_pct: (dealer.default_commission_bps ?? 0) / 100, status } : { name: '', phone: '', commission_pct: 12, status: 'active' },
  });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) => {
      const body = { name: v.name, default_commission_bps: Math.round(v.commission_pct * 100), status: v.status, ...(v.phone ? { contact_phone_e164: normaliseIndianPhone(v.phone) ?? undefined } : {}) };
      return dealer?.id ? api.admin.updateDealer(dealer.id, body) : api.admin.createDealer(body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'dealers'] });
      toast.success(t('saved'));
      onClose();
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={dealer ? t('edit') : t('add')} closeLabel={tc('close')}>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={t('name')} required error={e.name ? tv(e.name.message ?? 'required', { n: 2 }) : undefined}><Input {...form.register('name')} /></Field>
          <Field label={t('phone')} error={e.phone ? tv('phone') : undefined}><Input type="tel" {...form.register('phone')} /></Field>
          <Field label={t('commission')} required error={e.commission_pct ? tv(e.commission_pct.message ?? 'number', { n: 0, max: 40 }) : undefined}><Input type="number" step="0.5" {...form.register('commission_pct')} /></Field>
          <Field label={tc('status')}>
            <Select {...form.register('status')}>
              {(['active', 'suspended', 'terminated'] as const).map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
            </Select>
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>{tc('cancel')}</Button>
            <Button type="submit" loading={m.isPending}>{tc('save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DealersAdmin() {
  const t = useTranslations('admin.dealers');
  const tc = useTranslations('common');
  const list = useQuery({ queryKey: ['admin', 'dealers'], queryFn: api.admin.dealers, select: (p) => p.items });
  const [editing, setEditing] = useState<Dealer | null | 'new'>(null);
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={<Button onClick={() => setEditing('new')}><Plus aria-hidden /> {t('add')}</Button>} />
      <QueryView query={list} rows={4} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <Table label={t('title')}>
            <THead><TR><TH>{t('name')}</TH><TH>{t('city')}</TH><TH>{t('phone')}</TH><TH className="text-end">{t('commission')}</TH><TH>{tc('status')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
            <TBody>
              {xs.map((d) => (
                <TR key={d.id}>
                  <TD className="font-medium">{d.name}</TD>
                  <TD>{asString(asRecord(d.metadata).city) || '—'}</TD>
                  <TD className="tabular">{d.contact_phone_e164 ? `••••${d.contact_phone_e164.slice(-4)}` : '—'}</TD>
                  <TD className="tabular text-end">{(d.default_commission_bps ?? 0) / 100}%</TD>
                  <TD><Badge tone={d.status === 'active' ? 'success' : 'danger'}>{t.has(`statuses.${d.status}`) ? t(`statuses.${d.status}`) : d.status}</Badge></TD>
                  <TD className="text-end"><Button size="sm" variant="ghost" onClick={() => setEditing(d)}><Pencil aria-hidden /> {tc('edit')}</Button></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </QueryView>
      {editing ? <DealerDialog dealer={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

function PlanRow({ plan }: { plan: Plan }) {
  const t = useTranslations('admin.plans');
  const tc = useTranslations('common');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const name = pickLocale(plan.name, locale) || plan.code || '';
  const initialPrice = String((plan.price_paise ?? 0) / 100);
  const [price, setPrice] = useState(initialPrice);
  const [active, setActive] = useState(Boolean(plan.active));
  const [retention, setRetention] = useState(String(plan.retention_days ?? ''));
  const valid = Number(price) > 0 && Number(price) < 100_000;
  const dirty = price !== initialPrice || active !== Boolean(plan.active) || retention !== String(plan.retention_days ?? '');
  const features = Object.entries(asRecord(plan.features)).filter(([, v]) => v === true).map(([k]) => k);
  const m = useMutation({
    mutationFn: () =>
      api.admin.updatePlan(plan.id ?? '', { price_paise: Math.round(Number(price) * 100), active, retention_days: retention ? (Number(retention) as 30 | 90 | 365) : null }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'plans'] });
      toast.success(t('saved', { name }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <TR>
      <TD className="font-medium">{name}<span className="block text-xs text-muted-foreground">{features.join(', ')}</span></TD>
      <TD><Input aria-label={t('priceFor', { name })} type="number" min={1} step="1" value={price} onChange={(e) => setPrice(e.target.value)} className="h-9 w-28" aria-invalid={!valid || undefined} /></TD>
      <TD>
        <Select aria-label={t('retentionFor', { name })} value={retention} onChange={(e) => setRetention(e.target.value)} className="h-9 w-32">
          <option value="">{t('noRetentionTier')}</option>
          {([30, 90, 365] as const).map((d) => <option key={d} value={d}>{t('days', { n: d })}</option>)}
        </Select>
      </TD>
      <TD><Switch checked={active} onCheckedChange={setActive} aria-label={t('activeFor', { name })} /></TD>
      <TD className="text-end">
        <ConfirmDialog trigger={<Button size="sm" disabled={!dirty || !valid}>{tc('save')}</Button>} title={t('confirmTitle', { name })} description={t('confirmDescription')} confirmLabel={tc('save')} requireReason onConfirm={() => m.mutateAsync()} />
      </TD>
    </TR>
  );
}

export function PlansAdmin() {
  const t = useTranslations('admin.plans');
  const list = useQuery({ queryKey: ['admin', 'plans'], queryFn: api.admin.plans, select: (p) => p.items });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={list} rows={3}>
        {(xs) => (
          <Table label={t('title')}>
            <THead><TR><TH>{t('plan')}</TH><TH>{t('pricePerCamera')}</TH><TH>{t('retention')}</TH><TH>{t('active')}</TH><TH><span className="sr-only">{t('save')}</span></TH></TR></THead>
            <TBody>{xs.map((p) => <PlanRow key={p.id} plan={p} />)}</TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}

export const paymentSchema = z.object({
  method: z.enum(MANUAL_PAYMENT_METHODS),
  reference: z.string().trim().min(1, 'required').max(100, 'max').regex(/^[A-Za-z0-9 ./_#-]+$/, 'invalidFormat'),
  amount: z.coerce.number().positive('number'),
  paid_at: z.string().min(1, 'required').refine((v) => !Number.isNaN(Date.parse(v)) && Date.parse(v) <= Date.now() + 5 * 60_000, 'range'),
  note: z.string().trim().max(500, 'max'),
});

/** Current local time as a datetime-local value (yyyy-MM-ddTHH:mm). */
function localDateTimeNow(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** Record an offline payment (cash / UPI / NEFT / RTGS / cheque) — POST /invoices/{id}/payments (billing:manage, audited). */
function RecordPaymentDialog({ invoice }: { invoice: Invoice }) {
  const t = useTranslations('admin.invoices');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [open, setOpen] = useState(false);
  const outstanding = Math.max(0, (invoice.total_paise ?? 0) - (invoice.amount_paid_paise ?? 0));
  type V = z.infer<typeof paymentSchema>;
  const form = useForm<V>({ resolver: zodResolver(paymentSchema) as never, defaultValues: { method: 'upi', reference: '', amount: outstanding / 100, paid_at: '', note: '' } });
  const openDialog = () => {
    form.setValue('paid_at', localDateTimeNow());
    setOpen(true);
  };
  const m = useMutation({
    mutationFn: (v: V) =>
      api.admin.recordPayment(invoice.id ?? '', { method: v.method, reference: v.reference, amount_paise: Math.round(v.amount * 100), paid_at: new Date(v.paid_at).toISOString(), ...(v.note ? { note: v.note } : {}) }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'invoices'] });
      toast.success(t('paymentRecorded', { n: r.invoice.number ?? '' }));
      setOpen(false);
      form.reset();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const e = form.formState.errors;
  const err = (k: keyof V) => (e[k] ? tv(String(e[k]?.message ?? 'required'), { n: 1, max: k === 'note' ? 500 : 100 }) : undefined);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button size="sm" variant="outline" onClick={openDialog} data-testid="record-payment"><IndianRupee aria-hidden /> {t('recordPayment')}</Button>
      <DialogContent title={t('recordPaymentFor', { n: invoice.number ?? '' })} description={t('outstanding', { amount: formatPaise(outstanding, locale) })} closeLabel={tc('close')}>
        <form noValidate className="grid gap-3 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={t('paymentMethod')} required>
            <Select {...form.register('method')}>
              {MANUAL_PAYMENT_METHODS.map((x) => <option key={x} value={x}>{t(`paymentMethods.${x}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('paymentReference')} required error={err('reference')} description={t('paymentReferenceHint')}><Input {...form.register('reference')} autoComplete="off" /></Field>
          <Field label={t('paymentAmount')} required error={err('amount')}><Input type="number" step="0.01" min={0.01} {...form.register('amount')} /></Field>
          <Field label={t('paidAt')} required error={err('paid_at')}><Input type="datetime-local" {...form.register('paid_at')} /></Field>
          <Field label={t('paymentNote')} error={err('note')} className="sm:col-span-2"><Textarea rows={2} {...form.register('note')} /></Field>
          <DialogFooter className="sm:col-span-2">
            <Button variant="outline" onClick={() => setOpen(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={m.isPending} data-testid="record-payment-save">{t('recordPayment')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function InvoicesAdmin() {
  const t = useTranslations('admin.invoices');
  const tb = useTranslations('billing');
  const tc = useTranslations('common');
  const locale = useLocale();
  const { can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [status, setStatus] = useState('');
  const list = useQuery({ queryKey: ['admin', 'invoices', status], queryFn: () => api.admin.invoices(status ? { status } : {}), select: (p) => p.items });
  const tenants = useQuery({ queryKey: ['admin', 'tenants', 'all'], queryFn: () => api.admin.tenants(), select: (p) => p.items });
  const issue = useMutation({
    mutationFn: (id: string) => api.admin.issueInvoice(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'invoices'] });
      toast.success(t('issued'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 grid max-w-xs gap-1">
        <Label htmlFor="inv-s">{tc('status')}</Label>
        <Select id="inv-s" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{tc('all')}</option>
          {(['draft', 'issued', 'partially_paid', 'overdue', 'paid', 'void'] as const).map((s) => <option key={s} value={s}>{tb(`invoiceStatus.${s}`)}</option>)}
        </Select>
      </div>
      <QueryView query={list} rows={4} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <Table label={t('title')}>
            <THead><TR><TH>{tb('number')}</TH><TH>{t('tenant')}</TH><TH>{tb('period')}</TH><TH className="text-end">{tb('amount')}</TH><TH>{tc('status')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
            <TBody>
              {xs.map((i) => (
                <TR key={i.id}>
                  <TD className="tabular">{i.number ?? '—'}</TD>
                  <TD>{tenants.data?.find((x) => x.id === i.tenant_id)?.name ?? i.customer_legal_name ?? '—'}</TD>
                  <TD className="tabular">{i.period_start?.slice(0, 7) ?? '—'}</TD>
                  <TD className="tabular text-end">{formatPaise(i.total_paise ?? 0, locale)}</TD>
                  <TD><InvoiceStatus status={i.status} /></TD>
                  <TD className="text-end">
                    <div className="flex flex-wrap justify-end gap-1">
                      {i.status === 'draft' ? (
                        <ConfirmDialog trigger={<Button size="sm" variant="outline">{t('issue')}</Button>} title={t('issueTitle', { n: i.number ?? '' })} description={t('issueHint')} confirmLabel={t('issue')} onConfirm={() => issue.mutateAsync(i.id ?? '')} />
                      ) : null}
                      {i.status && i.status !== 'draft' && i.status !== 'void' ? <DocumentButton label={tb('pdf')} load={() => api.invoicePdf(i.id ?? '')} aria-label={tb('pdfFor', { n: i.number ?? '' })} /> : null}
                      {can('admin:payments') && (i.status === 'issued' || i.status === 'partially_paid' || i.status === 'overdue') ? <RecordPaymentDialog invoice={i} /> : null}
                    </div>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}

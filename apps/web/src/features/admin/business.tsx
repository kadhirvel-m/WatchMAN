'use client';
import { useDeferredValue, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Eye, Pencil, Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { AdminTenant, Dealer, Plan } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { formatPaise } from '@/lib/utils';

const TENANT_STATUSES: AdminTenant['status'][] = ['active', 'shadow', 'grace', 'read_only', 'paused'];
const STATUS_TONE: Record<AdminTenant['status'], 'success' | 'info' | 'warning' | 'danger' | 'neutral'> = { active: 'success', shadow: 'info', grace: 'warning', read_only: 'warning', paused: 'danger' };

export function TenantsAdmin() {
  const t = useTranslations('admin.tenants');
  const tc = useTranslations('common');
  const locale = useLocale();
  const { can } = useMe();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState<{ tenant: AdminTenant; status: AdminTenant['status'] } | null>(null);
  const dq = useDeferredValue(q);
  const list = useQuery({ queryKey: ['admin', 'tenants', dq, status], queryFn: () => api.admin.tenants({ q: dq, status }) });
  const change = useMutation({
    mutationFn: (v: { id: string; status: AdminTenant['status']; reason: string }) => api.admin.updateTenantStatus(v.id, { status: v.status, reason: v.reason }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'tenants'] });
      toast.success(t('statusChanged'));
    },
  });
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
            <THead><TR><TH>{t('name')}</TH><TH>{t('vertical')}</TH><TH>{t('dealer')}</TH><TH>{t('plan')}</TH><TH className="text-end">{t('cameras')}</TH><TH className="text-end">{t('mrr')}</TH><TH>{tc('status')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
            <TBody>
              {xs.map((x) => (
                <TR key={x.id}>
                  <TD><span className="font-medium">{x.name}</span><span className="block text-xs text-muted-foreground">{x.city} · <Time value={x.created_at} mode="date" /></span></TD>
                  <TD>{t(`verticals.${x.vertical}`)}</TD>
                  <TD>{x.dealer_name ?? '—'}</TD>
                  <TD>{x.plan_id}</TD>
                  <TD className="tabular text-end">{x.cameras_online}/{x.cameras}</TD>
                  <TD className="tabular text-end">{formatPaise(x.mrr_paise, locale)}</TD>
                  <TD><Badge tone={STATUS_TONE[x.status]}>{t(`statuses.${x.status}`)}</Badge></TD>
                  <TD>
                    <div className="flex justify-end gap-1">
                      {can('admin:impersonate') ? (
                        <Button size="sm" variant="ghost" asChild>
                          <Link href={`/admin/view-as?tenant=${x.id}`} aria-label={t('viewAsTenant', { name: x.name })}><Eye aria-hidden /></Link>
                        </Button>
                      ) : null}
                      <Select
                        aria-label={t('changeStatusFor', { name: x.name })}
                        className="h-9 w-36"
                        value=""
                        onChange={(e) => {
                          const next = e.target.value as AdminTenant['status'] | '';
                          if (next) setPending({ tenant: x, status: next });
                        }}
                      >
                        <option value="">{t('changeStatus')}</option>
                        {TENANT_STATUSES.filter((s) => s !== x.status).map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
                      </Select>
                    </div>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </QueryView>
      {pending ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setPending(null)}
          trigger={<span hidden />}
          title={t('confirmStatus', { name: pending.tenant.name, status: t(`statuses.${pending.status}`) })}
          description={t(`statusEffects.${pending.status}`)}
          confirmLabel={t('apply')}
          destructive={pending.status === 'paused' || pending.status === 'read_only'}
          requireReason
          onConfirm={({ reason }) => change.mutateAsync({ id: pending.tenant.id, status: pending.status, reason })}
        />
      ) : null}
    </>
  );
}

const dealerSchema = z.object({
  name: z.string().trim().min(2, 'min').max(80, 'max'),
  city: z.string().trim().min(2, 'min').max(60, 'max'),
  commission_pct: z.coerce.number().min(0, 'min').max(40, 'max'),
});

function DealerDialog({ dealer, onClose }: { dealer: Dealer | null; onClose: () => void }) {
  const t = useTranslations('admin.dealers');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  type V = z.infer<typeof dealerSchema>;
  const form = useForm<V>({ resolver: zodResolver(dealerSchema) as never, defaultValues: dealer ? { name: dealer.name, city: dealer.city, commission_pct: dealer.commission_pct } : { name: '', city: '', commission_pct: 12 } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) => api.admin.saveDealer({ ...(dealer ? { id: dealer.id } : {}), ...v }),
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
          <Field label={t('city')} required error={e.city ? tv(e.city.message ?? 'required', { n: 2 }) : undefined}><Input {...form.register('city')} /></Field>
          <Field label={t('commission')} required error={e.commission_pct ? tv(e.commission_pct.message ?? 'number', { n: 0, max: 40 }) : undefined}><Input type="number" step="0.5" {...form.register('commission_pct')} /></Field>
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
  const list = useQuery({ queryKey: ['admin', 'dealers'], queryFn: api.admin.dealers });
  const [editing, setEditing] = useState<Dealer | null | 'new'>(null);
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={<Button onClick={() => setEditing('new')}><Plus aria-hidden /> {t('add')}</Button>} />
      <QueryView query={list} rows={4} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <Table label={t('title')}>
            <THead><TR><TH>{t('name')}</TH><TH>{t('city')}</TH><TH className="text-end">{t('customers')}</TH><TH className="text-end">{t('commission')}</TH><TH>{tc('status')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
            <TBody>
              {xs.map((d) => (
                <TR key={d.id}>
                  <TD className="font-medium">{d.name}</TD>
                  <TD>{d.city}</TD>
                  <TD className="tabular text-end">{d.tenants}</TD>
                  <TD className="tabular text-end">{d.commission_pct}%</TD>
                  <TD><Badge tone={d.status === 'active' ? 'success' : 'danger'}>{t(`statuses.${d.status}`)}</Badge></TD>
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
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [price, setPrice] = useState(String(plan.price_paise_per_camera_month / 100));
  const [retention, setRetention] = useState(String(plan.retention_days));
  const [active, setActive] = useState(plan.active);
  const valid = Number(price) > 0 && Number(price) < 100_000 && [7, 15, 30, 60, 90, 180].includes(Number(retention));
  const dirty = price !== String(plan.price_paise_per_camera_month / 100) || retention !== String(plan.retention_days) || active !== plan.active;
  const m = useMutation({
    mutationFn: () => api.admin.savePlan({ ...plan, price_paise_per_camera_month: Math.round(Number(price) * 100), retention_days: Number(retention), active }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'plans'] });
      toast.success(t('saved', { name: plan.name }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <TR>
      <TD className="font-medium">{plan.name}<span className="block text-xs text-muted-foreground">{plan.features.join(', ')}</span></TD>
      <TD><Input aria-label={t('priceFor', { name: plan.name })} type="number" min={1} step="1" value={price} onChange={(e) => setPrice(e.target.value)} className="h-9 w-28" aria-invalid={!valid || undefined} /></TD>
      <TD>
        <Select aria-label={t('retentionFor', { name: plan.name })} value={retention} onChange={(e) => setRetention(e.target.value)} className="h-9 w-28">
          {[7, 15, 30, 60, 90, 180].map((d) => <option key={d} value={d}>{t('days', { n: d })}</option>)}
        </Select>
      </TD>
      <TD><Switch checked={active} onCheckedChange={setActive} aria-label={t('activeFor', { name: plan.name })} /></TD>
      <TD className="text-end">
        <ConfirmDialog trigger={<Button size="sm" disabled={!dirty || !valid}>{tc('save')}</Button>} title={t('confirmTitle', { name: plan.name })} description={t('confirmDescription')} confirmLabel={tc('save')} requireReason onConfirm={() => m.mutateAsync()} />
      </TD>
    </TR>
  );
}

export function PlansAdmin() {
  const t = useTranslations('admin.plans');
  const list = useQuery({ queryKey: ['admin', 'plans'], queryFn: api.admin.plans });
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

export function InvoicesAdmin() {
  const t = useTranslations('admin.invoices');
  const tb = useTranslations('billing');
  const tc = useTranslations('common');
  const locale = useLocale();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const list = useQuery({ queryKey: ['admin', 'invoices', status], queryFn: () => api.admin.invoices({ status }) });
  const pay = useMutation({
    mutationFn: (v: { id: string; reference: string }) => api.admin.markInvoicePaid(v.id, { reference: v.reference }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'invoices'] });
      toast.success(t('markedPaid'));
    },
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 grid max-w-xs gap-1">
        <Label htmlFor="inv-s">{tc('status')}</Label>
        <Select id="inv-s" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{tc('all')}</option>
          {(['due', 'overdue', 'paid', 'void'] as const).map((s) => <option key={s} value={s}>{tb(`invoiceStatus.${s}`)}</option>)}
        </Select>
      </div>
      <QueryView query={list} rows={4} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <Table label={t('title')}>
            <THead><TR><TH>{tb('number')}</TH><TH>{t('tenant')}</TH><TH>{tb('period')}</TH><TH className="text-end">{tb('amount')}</TH><TH>{tc('status')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
            <TBody>
              {xs.map((i) => (
                <TR key={i.id}>
                  <TD className="tabular">{i.number}</TD>
                  <TD>{i.tenant_name}</TD>
                  <TD className="tabular">{i.period}</TD>
                  <TD className="tabular text-end">{formatPaise(i.amount_paise + i.gst_paise, locale)}</TD>
                  <TD><Badge tone={i.status === 'paid' ? 'success' : i.status === 'overdue' ? 'danger' : 'warning'}>{tb(`invoiceStatus.${i.status}`)}</Badge></TD>
                  <TD className="text-end">
                    {i.status !== 'paid' && i.status !== 'void' ? (
                      <ConfirmDialog trigger={<Button size="sm" variant="outline">{t('markPaid')}</Button>} title={t('markPaidTitle', { n: i.number })} description={t('markPaidHint')} confirmLabel={t('markPaid')} requireReason onConfirm={({ reason }) => pay.mutateAsync({ id: i.id, reference: reason })} />
                    ) : null}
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

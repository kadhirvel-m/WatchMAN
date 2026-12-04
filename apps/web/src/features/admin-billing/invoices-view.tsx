'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations, useNow } from 'next-intl';
import { toast } from 'sonner';
import { AlertTriangle, FilePlus2, FileText, IndianRupee, Send, Wallet } from 'lucide-react';
import { api, post } from '@/lib/api/client';
import type { Invoice } from '@/lib/api/types';
import { formatPaise } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { NativeSelect, useOnline } from '@/features/admin-shared/components';
import { liveSub, useAllInvoices, useAllSubscriptions, useLookups } from '@/features/admin-shared/queries';
import { pickLocale } from '@/lib/api/json';
import { PAYABLE, RecordPaymentButton, outstandingOf } from './record-payment';

export const INVOICE_STATUSES = ['draft', 'issued', 'partially_paid', 'overdue', 'paid', 'void'] as const;
export const INVOICE_TONE: Record<string, 'neutral' | 'info' | 'warning' | 'danger' | 'success'> = { draft: 'neutral', issued: 'info', partially_paid: 'warning', overdue: 'danger', paid: 'success', void: 'neutral' };

export function InvoiceStatusBadge({ status }: { status: string | null | undefined }) {
  const t = useTranslations('invoicing.status');
  const s = status ?? 'draft';
  return (
    <Badge size="sm" tone={INVOICE_TONE[s] ?? 'neutral'}>
      {t.has(s) ? t(s) : s}
    </Badge>
  );
}

interface Row {
  id: string;
  inv: Invoice;
  number: string;
  customer: string;
  issued: string;
  due: string;
  total: number;
  outstanding: number;
  status: string;
}

export function InvoicesView() {
  const t = useTranslations('invoicing');
  const tc = useTranslations('common');
  const f = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const invoices = useAllInvoices();
  const look = useLookups();
  const rows = useMemo<Row[]>(
    () =>
      (invoices.data ?? []).map((i) => ({
        id: i.id ?? '',
        inv: i,
        number: i.number ?? '',
        customer: look.tenantName(i.tenant_id),
        issued: i.issue_date ?? i.created_at ?? '',
        due: i.due_date ?? '',
        total: i.total_paise ?? 0,
        outstanding: i.status === 'draft' || i.status === 'void' ? 0 : outstandingOf(i),
        status: i.status ?? 'draft',
      })),
    [invoices.data, look],
  );
  const issue = useMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((x) => api.admin.issueInvoice(x))),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['invoices'] });
      toast.success(t('issued', { n: r.length }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const remind = useMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((x) => post('/invoices/{id}/payment-link', { params: { id: x } }))),
    onSuccess: (r) => toast.success(t('linksSent', { n: r.length })),
    onError: (e) => toast.error(errMsg(e)),
  });
  const canBill = can('admin:billing');
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('number', {
        id: 'number',
        cell: (c) => (
          <Link href={`/admin/invoices/${c.row.original.id}`} className="font-mono text-xs font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
            {c.getValue() || t('draft')}
          </Link>
        ),
      }),
      h.accessor('customer', { id: 'customer', filterFn: 'inSet', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
      h.accessor('issued', { id: 'issued', sortFn: 'datetime', cell: (c) => <Time value={c.getValue() || null} mode="date" className="whitespace-nowrap" /> }),
      h.accessor('due', {
        id: 'due',
        sortFn: 'datetime',
        cell: (c) => (
          <span className="whitespace-nowrap">
            <Time value={c.getValue() || null} mode="date" />
            {c.row.original.status === 'overdue' ? <AlertTriangle className="ms-1 inline size-3.5 text-destructive" aria-label={t('status.overdue')} /> : null}
          </span>
        ),
      }),
      h.accessor('total', { id: 'total', cell: (c) => <span className="tabular">{formatPaise(c.getValue(), locale)}</span> }),
      h.accessor('outstanding', { id: 'outstanding', cell: (c) => <span className="tabular font-medium">{c.getValue() ? formatPaise(c.getValue(), locale) : '—'}</span> }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <InvoiceStatusBadge status={c.getValue()} /> }),
      h.display({
        id: 'actions',
        cell: (c) => {
          const r = c.row.original;
          return (
            <span className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
              {canBill && PAYABLE.includes(r.status) ? <RecordPaymentButton invoice={r.inv} customer={r.customer} /> : null}
              {canBill && r.status === 'draft' ? (
                <Button size="xs" variant="secondary" loading={issue.isPending && issue.variables?.includes(r.id)} onClick={() => issue.mutate([r.id])}>
                  <Send aria-hidden />
                  {t('issue')}
                </Button>
              ) : null}
            </span>
          );
        },
      }),
    ],
    [h, locale, t, canBill, issue],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    number: { label: t('cols.number'), pinned: true },
    customer: { label: t('cols.customer') },
    issued: { label: t('cols.issued') },
    due: { label: t('cols.due') },
    total: { label: t('cols.total'), align: 'end', csv: (r) => (r.total / 100).toFixed(2) },
    outstanding: { label: t('cols.outstanding'), align: 'end', csv: (r) => (r.outstanding / 100).toFixed(2) },
    status: { label: tc('status') },
    actions: { label: tc('actions'), pinned: true, align: 'end', csv: () => null },
  };
  const nowMs = useNow({ updateInterval: 60_000 }).getTime();
  const sumStatus = (s: string[]) => rows.filter((r) => s.includes(r.status)).reduce((a, r) => a + r.outstanding, 0);
  const paid30 = rows.filter((r) => r.status === 'paid' && nowMs - Date.parse(r.inv.updated_at ?? '') < 30 * 86_400_000).reduce((a, r) => a + r.total, 0);
  const customers = [...new Set(rows.map((r) => r.customer))].sort();
  return (
    <div data-testid="invoices">
      <PageHeader title={t('title')} description={t('subtitle')} actions={canBill ? <NewInvoiceDialog /> : null} />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.outstanding')} icon={<Wallet />} loading={invoices.isPending} value={formatPaise(sumStatus(['issued', 'partially_paid', 'overdue']), locale)} hint={t('stats.outstandingHint', { n: rows.filter((r) => r.outstanding > 0).length })} />
        <Stat label={t('stats.overdue')} icon={<AlertTriangle />} loading={invoices.isPending} value={formatPaise(sumStatus(['overdue']), locale)} emphasis={sumStatus(['overdue']) ? 'danger' : undefined} hint={t('stats.overdueHint', { n: rows.filter((r) => r.status === 'overdue').length })} />
        <Stat label={t('stats.collected')} icon={<IndianRupee />} loading={invoices.isPending} value={formatPaise(paid30, locale)} hint={t('stats.collectedHint')} />
        <Stat label={t('stats.drafts')} icon={<FileText />} loading={invoices.isPending} value={f.number(rows.filter((r) => r.status === 'draft').length)} hint={t('stats.draftsHint')} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="inv"
          defaultSort="-issued"
          pageSize={25}
          csvName="watchman-invoices"
          searchPlaceholder={t('search')}
          loading={invoices.isPending}
          error={invoices.error}
          onRetry={() => void invoices.refetch()}
          emptyTitle={t('empty')}
          onRowClick={(r) => router.push(`/admin/invoices/${r.id}`)}
          facets={[
            { columnId: 'status', label: tc('status'), options: INVOICE_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })) },
            { columnId: 'customer', label: t('cols.customer'), options: customers.map((c) => ({ value: c, label: c })) },
          ]}
          bulkActions={
            canBill
              ? (sel, clear) => (
                  <>
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={!sel.some((r) => r.status === 'draft')}
                      onClick={() => {
                        issue.mutate(sel.filter((r) => r.status === 'draft').map((r) => r.id));
                        clear();
                      }}
                    >
                      <Send aria-hidden />
                      {t('issueSelected')}
                    </Button>
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={!sel.some((r) => r.outstanding > 0)}
                      onClick={() => {
                        remind.mutate(sel.filter((r) => r.outstanding > 0).map((r) => r.id));
                        clear();
                      }}
                    >
                      <IndianRupee aria-hidden />
                      {t('sendLinks')}
                    </Button>
                  </>
                )
              : undefined
          }
        />
      </Card>
    </div>
  );
}

/** Draft a one-off invoice (e.g. installation or extra cameras); GST split follows the customer's state. */
function NewInvoiceDialog() {
  const t = useTranslations('invoicing.new');
  const tc = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const look = useLookups();
  const subs = useAllSubscriptions();
  const [open, setOpen] = useState(false);
  const [tenant, setTenant] = useState('');
  const [desc, setDesc] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const sub = liveSub(subs.data, tenant);
  const plan = look.plan(sub?.plan_id);
  const m = useMutation({
    mutationFn: () => post('/invoices', { body: { tenant_id: tenant, due_in_days: 7, lines: [{ description: desc.trim(), quantity: Number(qty), unit_price_paise: Math.round(Number(price) * 100), sac_code: '998319' }] } }),
    onSuccess: (x) => {
      void qc.invalidateQueries({ queryKey: ['invoices'] });
      toast.success(t('created'));
      setOpen(false);
      router.push(`/admin/invoices/${x.id}`);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const subtotal = Math.round((Number(qty) || 0) * (Number(price) || 0) * 100);
  const inter = (look.tenant(tenant)?.state_code ?? '33') !== '33';
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button size="sm" onClick={() => setOpen(true)}>
        <FilePlus2 aria-hidden />
        {t('open')}
      </Button>
      <DialogContent size="lg">
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const next: Record<string, string> = {};
            if (!tenant) next.tenant = t('errors.tenant');
            if (desc.trim().length < 3) next.desc = t('errors.desc');
            if (!Number.isInteger(Number(qty)) || Number(qty) < 1) next.qty = t('errors.qty');
            if (!(Number(price) >= 0) || price === '') next.price = t('errors.price');
            setErrors(next);
            if (!Object.keys(next).length) m.mutate();
          }}
        >
          <DialogHeader title={t('title')} description={t('subtitle')} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('customer')} error={errors.tenant} className="sm:col-span-2">
              {(p) => (
                <NativeSelect
                  {...p}
                  value={tenant}
                  onChange={(e) => {
                    setTenant(e.target.value);
                    const s = liveSub(subs.data, e.target.value);
                    const pl = look.plan(s?.plan_id);
                    if (pl && !desc) {
                      setDesc(pickLocale(pl.name, locale));
                      setQty(String(s?.quantity ?? 1));
                      setPrice(String((pl.price_paise ?? 0) / 100));
                    }
                  }}
                >
                  <option value="">{tc('choose')}</option>
                  {look.tenants
                    .filter((x) => x.status !== 'cancelled')
                    .map((x) => (
                      <option key={x.id} value={x.id ?? ''}>
                        {x.name}
                      </option>
                    ))}
                </NativeSelect>
              )}
            </Field>
            <Field label={t('desc')} hint={plan ? t('descHint', { plan: pickLocale(plan.name, locale) }) : undefined} error={errors.desc} className="sm:col-span-2">
              {(p) => <Input {...p} value={desc} onChange={(e) => setDesc(e.target.value)} />}
            </Field>
            <Field label={t('qty')} error={errors.qty}>
              {(p) => <Input {...p} type="number" min={1} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />}
            </Field>
            <Field label={t('price')} error={errors.price}>
              {(p) => <Input {...p} type="number" min={0} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} leading={<span className="text-xs text-faint">₹</span>} />}
            </Field>
          </div>
          <dl className="grid grid-cols-2 gap-1 rounded-lg bg-surface-2 p-3 text-xs" aria-live="polite">
            <dt className="text-muted-foreground">{t('subtotal')}</dt>
            <dd className="tabular text-end">{formatPaise(subtotal, locale)}</dd>
            <dt className="text-muted-foreground">{inter ? 'IGST 18%' : 'CGST 9% + SGST 9%'}</dt>
            <dd className="tabular text-end">{formatPaise(Math.round(subtotal * 0.18), locale)}</dd>
            <dt className="font-medium">{t('total')}</dt>
            <dd className="tabular text-end font-semibold">{formatPaise(Math.round(subtotal * 1.18), locale)}</dd>
          </dl>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {tc('cancel')}
            </Button>
            <Button type="submit" loading={m.isPending} disabled={!online}>
              {t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

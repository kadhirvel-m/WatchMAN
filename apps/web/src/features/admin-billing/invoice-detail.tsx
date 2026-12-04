'use client';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, Copy, Download, Link2, Send } from 'lucide-react';
import { api, get, post } from '@/lib/api/client';
import { formatPaise } from '@/lib/utils';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { useCrumb } from '@/components/shell/shell-context';
import { KeyValues, PanelCard, ReasonDialog, useCopy, useOnline } from '@/features/admin-shared/components';
import { useAllInvoices, useLookups } from '@/features/admin-shared/queries';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { InvoiceStatusBadge } from './invoices-view';
import { PAYABLE, RecordPaymentButton, outstandingOf } from './record-payment';

export function InvoiceDetail({ id }: { id: string }) {
  const t = useTranslations('invoicing');
  const td = useTranslations('invoicing.detail');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const { can } = useMe();
  const { copy, copied } = useCopy();
  const invoices = useAllInvoices();
  const look = useLookups();
  const inv = invoices.data?.find((x) => x.id === id);
  useCrumb(inv ? (inv.number ?? t('draft')) : null);
  const lines = useQuery({ queryKey: ['invoice-lines', id], queryFn: () => get('/invoice-lines', { query: { invoice_id: id, limit: 200 } as never }), select: (p) => p.items });
  const payments = useQuery({ queryKey: ['payments', 'invoice', id], queryFn: () => get('/payments', { query: { invoice_id: id, limit: 100 } }), select: (p) => p.items });
  const issue = useMutation({
    mutationFn: () => api.admin.issueInvoice(id),
    onSuccess: (x) => {
      void qc.invalidateQueries({ queryKey: ['invoices'] });
      toast.success(td('issuedAs', { n: x.number ?? '' }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const link = useMutation({ mutationFn: () => post('/invoices/{id}/payment-link', { params: { id } }), onError: (e) => toast.error(errMsg(e)) });
  const pdf = useMutation({
    mutationFn: () => get('/invoices/{id}/pdf', { params: { id } }),
    onSuccess: (x) => window.open(x.url, '_blank', 'noopener'),
    onError: (e) => toast.error(errMsg(e)),
  });

  if (invoices.isPending)
    return (
      <LoadingRegion className="grid gap-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-72 w-full" />
      </LoadingRegion>
    );
  if (!invoices.data) return <ErrorState error={invoices.error} onRetry={() => void invoices.refetch()} />;
  if (!inv) return <EmptyState title={td('notFound')} />;
  const customer = look.tenantName(inv.tenant_id);
  const inter = (inv.igst_paise ?? 0) > 0;
  const canBill = can('admin:billing');
  return (
    <div data-testid="invoice-detail">
      <Link href="/admin/invoices" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
        {td('back')}
      </Link>
      <PageHeader
        title={inv.number ? td('title', { n: inv.number }) : td('draftTitle')}
        description={
          <Link href={`/admin/tenants/${inv.tenant_id}?tab=billing`} className="hover:underline">
            {inv.customer_legal_name || customer}
          </Link>
        }
        meta={<InvoiceStatusBadge status={inv.status} />}
        actions={
          <>
            {inv.status !== 'draft' ? (
              <Button size="sm" variant="secondary" loading={pdf.isPending} onClick={() => pdf.mutate()}>
                <Download aria-hidden />
                {td('pdf')}
              </Button>
            ) : null}
            {canBill && PAYABLE.includes(inv.status ?? '') ? (
              <>
                <Button size="sm" variant="secondary" loading={link.isPending} disabled={!online} onClick={() => link.mutate()}>
                  <Link2 aria-hidden />
                  {td('payLink')}
                </Button>
                <RecordPaymentButton invoice={inv} customer={customer} size="sm" />
              </>
            ) : null}
            {canBill && inv.status === 'draft' ? (
              <ReasonDialog
                title={td('issueTitle')}
                description={td('issueBody', { name: customer, amount: formatPaise(inv.total_paise ?? 0, locale) })}
                confirmLabel={td('issue')}
                requireReason={false}
                tone="default"
                trigger={
                  <Button size="sm" disabled={!online}>
                    <Send aria-hidden />
                    {td('issue')}
                  </Button>
                }
                onConfirm={() => issue.mutateAsync()}
              />
            ) : null}
          </>
        }
      />
      {link.data ? (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-2 px-4 py-2.5 text-[13px]">
          <span className="text-muted-foreground">{td('linkReady', { amount: formatPaise(link.data.amount_paise, locale) })}</span>
          <code className="min-w-0 flex-1 truncate font-mono text-xs">{link.data.url}</code>
          <Button size="xs" variant="secondary" onClick={() => copy(link.data.url)}>
            <Copy aria-hidden />
            {copied === link.data.url ? td('copied') : td('copy')}
          </Button>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="grid content-start gap-4">
          <PanelCard title={td('lines')} query={lines} bodyClassName="p-0">
            {(lines.data ?? []).length === 0 ? (
              <EmptyState compact title={td('noLines')} />
            ) : (
              <Table label={td('lines')}>
                <THead>
                  <TR>
                    <TH>{td('desc')}</TH>
                    <TH>SAC</TH>
                    <TH className="text-end">{td('qty')}</TH>
                    <TH className="text-end">{td('rate')}</TH>
                    <TH className="text-end">{td('amount')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {(lines.data ?? []).map((l) => (
                    <TR key={l.id}>
                      <TD>{l.description}</TD>
                      <TD className="font-mono text-xs">{l.sac_code ?? '—'}</TD>
                      <TD className="tabular text-end">{l.quantity}</TD>
                      <TD className="tabular text-end">{formatPaise(l.unit_price_paise ?? 0, locale)}</TD>
                      <TD className="tabular text-end">{formatPaise(l.amount_paise ?? (l.quantity ?? 0) * (l.unit_price_paise ?? 0), locale)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
            <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 border-t border-border-subtle p-4 text-[13px]">
              <dt className="text-muted-foreground">{td('taxable')}</dt>
              <dd className="tabular text-end">{formatPaise(inv.taxable_paise ?? inv.subtotal_paise ?? 0, locale)}</dd>
              {inter ? (
                <>
                  <dt className="text-muted-foreground">IGST 18%</dt>
                  <dd className="tabular text-end">{formatPaise(inv.igst_paise ?? 0, locale)}</dd>
                </>
              ) : (
                <>
                  <dt className="text-muted-foreground">CGST 9%</dt>
                  <dd className="tabular text-end">{formatPaise(inv.cgst_paise ?? 0, locale)}</dd>
                  <dt className="text-muted-foreground">SGST 9%</dt>
                  <dd className="tabular text-end">{formatPaise(inv.sgst_paise ?? 0, locale)}</dd>
                </>
              )}
              <dt className="font-semibold">{td('total')}</dt>
              <dd className="tabular text-end font-semibold">{formatPaise(inv.total_paise ?? 0, locale)}</dd>
              <dt className="text-muted-foreground">{td('paid')}</dt>
              <dd className="tabular text-end">{formatPaise(inv.amount_paid_paise ?? 0, locale)}</dd>
              <dt className="font-medium">{td('balance')}</dt>
              <dd className="tabular text-end font-medium">{formatPaise(inv.status === 'draft' ? 0 : outstandingOf(inv), locale)}</dd>
            </dl>
          </PanelCard>
          <PanelCard title={td('payments')} query={payments} bodyClassName="p-0">
            {(payments.data ?? []).length === 0 ? (
              <EmptyState compact title={td('noPayments')} />
            ) : (
              <Table label={td('payments')}>
                <THead>
                  <TR>
                    <TH>{td('date')}</TH>
                    <TH>{td('method')}</TH>
                    <TH>{td('reference')}</TH>
                    <TH className="text-end">{td('amount')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {(payments.data ?? []).map((p) => (
                    <TR key={p.id}>
                      <TD>
                        <Time value={p.captured_at ?? p.created_at ?? null} mode="date" />
                      </TD>
                      <TD>{p.method ?? p.provider}</TD>
                      <TD className="font-mono text-xs">{p.provider_payment_id ?? '—'}</TD>
                      <TD className="tabular text-end">{formatPaise(p.amount_paise ?? 0, locale)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </PanelCard>
        </div>
        <Card>
          <CardHeader title={td('gst')} />
          <CardContent>
            <KeyValues
              cols={1}
              items={[
                { label: td('supplierGstin'), value: inv.supplier_gstin || '—', mono: true },
                { label: td('customerGstin'), value: inv.customer_gstin || td('unregistered'), mono: true },
                { label: td('placeOfSupply'), value: inv.place_of_supply || '—' },
                { label: td('period'), value: inv.period_start ? <><Time value={inv.period_start} mode="date" /> – <Time value={inv.period_end ?? null} mode="date" /></> : '—' },
                { label: td('issueDate'), value: <Time value={inv.issue_date ?? null} mode="date" /> },
                { label: td('dueDate'), value: <Time value={inv.due_date ?? null} mode="date" /> },
                { label: 'IRN', value: inv.irn ? <span className="break-all">{inv.irn}</span> : td('noIrn'), mono: true },
                { label: td('reverseCharge'), value: inv.reverse_charge ? td('yes') : td('no') },
              ]}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

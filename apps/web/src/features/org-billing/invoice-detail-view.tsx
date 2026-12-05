'use client';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { CreditCard, FileX } from 'lucide-react';
import { api, post } from '@/lib/api/client';
import { DocumentButton } from '@/components/common/document-button';
import { Time } from '@/components/common/time';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useInvoice, useInvoiceLines, usePayments } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, DetailList, DetailSkeleton, GatedButton, isNotImplemented, useEnumLabel, useMoney } from '@/features/org-shared/ui';
import { balanceOf, InvoiceBadge, isPayable, PaymentBadge } from './shared';

export function InvoiceDetailView({ id }: { id: string }) {
  const t = useTranslations('invoices.detail');
  const money = useMoney();
  const errMsg = useErrorMessage();
  const inv = useInvoice(id);
  const lines = useInvoiceLines(id);
  const payments = usePayments({ invoice_id: id });
  const gate = useWriteGate('billing:read', { whileFrozen: true });
  const methodLabel = useEnumLabel('payments.method');
  const pay = useMutation({
    mutationFn: () => post('/invoices/{id}/payment-link', { params: { id } }),
    onSuccess: (l) => {
      if (/^https:\/\//.test(l.url)) window.open(l.url, '_blank', 'noopener,noreferrer');
      toast.success(t('linkReady', { amount: money(l.amount_paise) }));
    },
    onError: (e) => toast.error(isNotImplemented(e) ? t('payUnavailable') : errMsg(e)),
  });

  if (!inv.data) return inv.isPending ? <DetailSkeleton /> : <ApiErrorState error={inv.error} onRetry={() => void inv.refetch()} />;
  const i = inv.data;
  const addr = (i.billing_address ?? {}) as Record<string, string>;
  const igst = (i.igst_paise ?? 0) > 0;
  const rate = (i.gst_rate_bps ?? 1800) / 100;
  const balance = balanceOf(i);

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner context="billing" />
      <div>
        <BackLink href="/billing/invoices">{t('back')}</BackLink>
        <PageHeader
          title={<span className="font-mono">{i.number ?? '—'}</span>}
          description={t('subtitle')}
          meta={<InvoiceBadge status={i.status} />}
          actions={
            <>
              {i.status !== 'draft' && i.status !== 'void' ? <DocumentButton size="md" label={t('pdf')} load={() => api.invoicePdf(id)} data-testid="invoice-pdf" /> : null}
              {isPayable(i.status) ? (
                <GatedButton gate={gate} loading={pay.isPending} onClick={() => pay.mutate()} data-testid="pay-invoice">
                  <CreditCard aria-hidden />
                  {t('pay', { amount: money(balance) })}
                </GatedButton>
              ) : null}
            </>
          }
        />
      </div>
      {i.status === 'void' ? <p role="note" className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground">{t('voidNote')}</p> : null}
      {i.status === 'partially_paid' ? <p role="note" className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">{t('partialNote', { paid: money(i.amount_paid_paise), balance: money(balance) })}</p> : null}

      <Tabs defaultValue="invoice">
        <TabsList aria-label={t('tabs')}>
          <TabsTrigger value="invoice">{t('tab.invoice')}</TabsTrigger>
          <TabsTrigger value="payments" count={payments.data?.length}>{t('tab.payments')}</TabsTrigger>
        </TabsList>
        <TabsContent value="invoice" className="mt-4">
          <Card>
            <CardContent className="grid gap-6 py-5">
              <div className="grid gap-6 md:grid-cols-2">
                <section>
                  <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">{t('supplier')}</h2>
                  <DetailList items={[{ label: t('name'), value: 'WatchMAN Technologies Pvt Ltd' }, { label: t('gstin'), value: i.supplier_gstin, mono: true }, { label: t('stateCode'), value: i.supplier_state_code }]} />
                </section>
                <section>
                  <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">{t('billedTo')}</h2>
                  <DetailList
                    items={[
                      { label: t('name'), value: i.customer_legal_name },
                      { label: t('gstin'), value: i.customer_gstin ?? t('unregistered'), mono: Boolean(i.customer_gstin) },
                      { label: t('address'), value: [addr.line1, addr.city, addr.state, addr.pincode].filter(Boolean).join(', ') || '—' },
                      { label: t('placeOfSupply'), value: i.place_of_supply },
                    ]}
                  />
                </section>
              </div>
              <DetailList
                cols={2}
                items={[
                  { label: t('issued'), value: <Time value={i.issue_date} mode="date" /> },
                  { label: t('due'), value: <Time value={i.due_date} mode="date" /> },
                  { label: t('period'), value: <><Time value={i.period_start} mode="date" /> – <Time value={i.period_end} mode="date" /></> },
                  { label: t('irn'), value: i.irn ? <span className="break-all font-mono text-2xs">{i.irn}</span> : '—' },
                  { label: t('reverse'), value: i.reverse_charge ? t('yes') : t('no') },
                ]}
              />
              <div className="scrollbar-thin overflow-x-auto">
                <table className="w-full min-w-[34rem] text-[13px]">
                  <caption className="sr-only">{t('lines')}</caption>
                  <thead>
                    <tr className="border-y border-border-subtle text-xs text-faint">
                      <th scope="col" className="py-2 pe-3 text-start font-medium">{t('description')}</th>
                      <th scope="col" className="px-3 py-2 text-start font-medium">{t('sac')}</th>
                      <th scope="col" className="px-3 py-2 text-end font-medium">{t('qty')}</th>
                      <th scope="col" className="px-3 py-2 text-end font-medium">{t('rate')}</th>
                      <th scope="col" className="py-2 ps-3 text-end font-medium">{t('amount')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(lines.data ?? []).map((l) => (
                      <tr key={l.id} className="border-b border-border-subtle">
                        <td className="py-2 pe-3">{l.description}</td>
                        <td className="px-3 py-2 font-mono text-xs">{l.sac_code ?? '998319'}</td>
                        <td className="px-3 py-2 text-end tabular">{l.quantity}</td>
                        <td className="px-3 py-2 text-end tabular">{money(l.unit_price_paise)}</td>
                        <td className="py-2 ps-3 text-end tabular">{money(l.amount_paise)}</td>
                      </tr>
                    ))}
                    {lines.data && !lines.data.length ? (
                      <tr><td colSpan={5} className="py-3 text-xs text-faint">{t('noLines')}</td></tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
              <dl className="ms-auto grid w-full max-w-xs gap-1.5 text-[13px]">
                {[
                  [t('subtotal'), i.subtotal_paise],
                  ...((i.discount_paise ?? 0) > 0 ? [[t('discount'), -(i.discount_paise ?? 0)]] : []),
                  [t('taxable'), i.taxable_paise],
                  ...(igst ? [[t('igst', { rate }), i.igst_paise]] : [[t('cgst', { rate: rate / 2 }), i.cgst_paise], [t('sgst', { rate: rate / 2 }), i.sgst_paise]]),
                ].map(([k, v]) => (
                  <div key={String(k)} className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="tabular">{money(v as number)}</dd>
                  </div>
                ))}
                <div className="flex justify-between gap-4 border-t border-border-subtle pt-1.5 font-semibold">
                  <dt>{t('total')}</dt>
                  <dd className="tabular">{money(i.total_paise)}</dd>
                </div>
                <div className="flex justify-between gap-4 text-muted-foreground">
                  <dt>{t('paid')}</dt>
                  <dd className="tabular">{money(i.amount_paid_paise)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>{t('balance')}</dt>
                  <dd className={balance > 0 ? 'tabular font-semibold text-warning' : 'tabular'}>{money(balance)}</dd>
                </div>
              </dl>
              {i.pdf_sha256 ? <p className="break-all font-mono text-2xs text-faint">sha256 {i.pdf_sha256}</p> : null}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="payments" className="mt-4">
          <Card>
            <CardHeader title={t('tab.payments')} />
            {payments.error ? (
              <ApiErrorState error={payments.error} onRetry={() => void payments.refetch()} compact />
            ) : payments.data?.length ? (
              <ul className="divide-y divide-border-subtle border-t border-border-subtle">
                {payments.data.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-[13px]">
                    <span className="min-w-0 flex-1">
                      {methodLabel(p.method)}
                      <span className="block text-xs text-muted-foreground"><Time value={p.captured_at ?? p.created_at} /> {p.failure_reason ? `· ${p.failure_reason}` : ''}</span>
                    </span>
                    <span className="tabular">{money(p.amount_paise)}</span>
                    <PaymentBadge status={p.status} />
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState compact icon={<FileX />} title={t('noPayments')} />
            )}
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

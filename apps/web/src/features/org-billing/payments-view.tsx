'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { CreditCard, Landmark, Smartphone } from 'lucide-react';
import type { Schemas } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { useInvoices, usePayments, useSubscriptions } from '@/features/org-shared/queries';
import { StandingBanner } from '@/features/org-shared/standing';
import { ApiErrorState, DetailList, PageSkeleton, useEnumLabel, useMoney } from '@/features/org-shared/ui';
import { BillingNav, PaymentBadge } from './shared';

type Payment = Schemas['Payments'];
interface Row extends Payment {
  invoiceNumber: string;
}

export function PaymentsView() {
  const t = useTranslations('payments');
  const money = useMoney();
  const methodLabel = useEnumLabel('payments.method');
  const statusLabel = useEnumLabel('payments.status');
  const payments = usePayments();
  const invoices = useInvoices();
  const subs = useSubscriptions();
  const rows: Row[] = useMemo(() => {
    const num = new Map((invoices.data ?? []).map((i) => [i.id ?? '', i.number ?? '']));
    return [...(payments.data ?? [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map((p) => ({ ...p, invoiceNumber: num.get(p.invoice_id ?? '') ?? '—' }));
  }, [payments.data, invoices.data]);

  const helper = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      helper.accessor((r) => r.captured_at ?? r.created_at ?? '', { id: 'date', cell: (c) => <Time value={c.getValue()} /> }),
      helper.accessor('invoiceNumber', { id: 'invoice', cell: (c) => <Link href={`/billing/invoices/${c.row.original.invoice_id}`} className="font-mono text-xs hover:underline" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link> }),
      helper.accessor((r) => r.method ?? '', { id: 'method', filterFn: 'inSet', cell: (c) => methodLabel(c.getValue()) }),
      helper.accessor((r) => r.amount_paise ?? 0, { id: 'amount', cell: (c) => <span className="tabular">{money(c.getValue())}</span> }),
      helper.accessor((r) => r.status ?? '', { id: 'status', filterFn: 'inSet', cell: (c) => <PaymentBadge status={c.getValue()} /> }),
      helper.accessor((r) => r.failure_reason ?? (r.refunded_paise ? t('refunded', { amount: money(r.refunded_paise) }) : ''), { id: 'note', cell: (c) => <span className="text-xs text-muted-foreground">{c.getValue() || '—'}</span> }),
      helper.accessor((r) => r.provider_payment_id ?? '', { id: 'ref', cell: (c) => <span className="font-mono text-2xs text-faint">{c.getValue()}</span> }),
    ],
    [helper, money, methodLabel, t],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    date: { label: t('col.date') },
    invoice: { label: t('col.invoice') },
    method: { label: t('col.method') },
    amount: { label: t('col.amount'), align: 'end', csv: (r) => ((r.amount_paise ?? 0) / 100).toFixed(2) },
    status: { label: t('col.status') },
    note: { label: t('col.note') },
    ref: { label: t('col.ref') },
  };

  if (!payments.data) return payments.isPending ? <PageSkeleton /> : <ApiErrorState error={payments.error} onRetry={() => void payments.refetch()} />;
  const sub = subs.data?.[0];

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner context="billing" />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <BillingNav />
      <div className="grid gap-5 lg:grid-cols-[1fr_20rem] [&>*]:min-w-0">
        <Card className="overflow-hidden">
          {rows.length ? (
            <DataGrid
              data={rows}
              columns={columns}
              info={info}
              getRowId={(r) => r.id ?? ''}
              label={t('title')}
              urlKey="pay"
              csvName="payments"
              searchPlaceholder={t('search')}
              facets={[
                { columnId: 'status', label: t('col.status'), options: [...new Set(rows.map((r) => r.status ?? ''))].map((v) => ({ value: v, label: statusLabel(v) })) },
                { columnId: 'method', label: t('col.method'), options: [...new Set(rows.map((r) => r.method ?? ''))].map((v) => ({ value: v, label: methodLabel(v) })) },
              ]}
            />
          ) : (
            <EmptyState icon={<CreditCard />} title={t('empty')} />
          )}
        </Card>
        <aside className="grid content-start gap-4">
          <Card data-testid="mandate-card">
            <CardHeader title={t('mandate.title')} description={t('mandate.hint')} icon={sub?.mandate_type === 'upi_autopay' ? <Smartphone /> : <Landmark />} />
            <CardContent>
              {sub?.mandate_status ? (
                <DetailList
                  items={[
                    { label: t('mandate.type'), value: methodLabel(sub.mandate_type) },
                    { label: t('mandate.ref'), value: sub.mandate_ref, mono: true },
                    { label: t('mandate.status'), value: <Badge size="sm" tone={sub.mandate_status === 'active' ? 'success' : 'danger'}>{statusLabel(sub.mandate_status)}</Badge> },
                    { label: t('mandate.max'), value: money(sub.mandate_max_paise) },
                    { label: t('mandate.provider'), value: sub.mandate_provider },
                  ]}
                />
              ) : (
                <p className="text-xs text-muted-foreground">{t('mandate.none')}</p>
              )}
              <p className="mt-3 text-xs text-faint">{t('mandate.change')}</p>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

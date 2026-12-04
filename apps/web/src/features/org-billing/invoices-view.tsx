'use client';
import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { FileText } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { Invoice } from '@/lib/api/types';
import { DocumentButton } from '@/components/common/document-button';
import { Time } from '@/components/common/time';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { toast } from '@/components/ds/toast';
import { useInvoices } from '@/features/org-shared/queries';
import { StandingBanner } from '@/features/org-shared/standing';
import { ApiErrorState, PageSkeleton, useMoney } from '@/features/org-shared/ui';
import { Button } from '@/components/ds/button';
import { balanceOf, BillingNav, InvoiceBadge, isPayable } from './shared';

export function InvoicesView() {
  const t = useTranslations('invoices');
  const ts = useTranslations('invoices.status') as unknown as (k: string) => string;
  const router = useRouter();
  const money = useMoney();
  const invoices = useInvoices();
  const rows = useMemo(() => [...(invoices.data ?? [])].sort((a, b) => String(b.issue_date).localeCompare(String(a.issue_date))), [invoices.data]);

  const helper = useMemo(() => gridColumnHelper<Invoice>(), []);
  const columns = useMemo(
    () => [
      helper.accessor((r) => r.number ?? '', { id: 'number', cell: (c) => <span className="font-mono text-xs font-medium">{c.getValue()}</span> }),
      helper.accessor((r) => r.issue_date ?? '', { id: 'issued', cell: (c) => <Time value={c.getValue()} mode="date" /> }),
      helper.accessor((r) => `${r.period_start ?? ''}`, { id: 'period', cell: (c) => <span className="text-xs text-muted-foreground"><Time value={c.row.original.period_start} mode="date" /> – <Time value={c.row.original.period_end} mode="date" /></span> }),
      helper.accessor((r) => r.total_paise ?? 0, { id: 'total', cell: (c) => <span className="tabular">{money(c.getValue())}</span> }),
      helper.accessor((r) => balanceOf(r), { id: 'balance', cell: (c) => <span className={c.getValue() > 0 ? 'tabular text-warning' : 'tabular text-faint'}>{money(c.getValue())}</span> }),
      helper.accessor((r) => r.status ?? '', { id: 'status', filterFn: 'inSet', cell: (c) => <InvoiceBadge status={c.getValue()} /> }),
      helper.accessor((r) => r.due_date ?? '', { id: 'due', cell: (c) => <Time value={c.getValue()} mode="date" /> }),
      helper.display({
        id: 'pdf',
        cell: (c) => {
          const i = c.row.original;
          return i.status && i.status !== 'draft' && i.status !== 'void' ? (
            <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} role="presentation">
              <DocumentButton size="sm" variant="ghost" label={t('pdf')} load={() => api.invoicePdf(i.id ?? '')} aria-label={t('pdfFor', { n: i.number ?? '' })} data-testid="invoice-pdf" />
            </span>
          ) : null;
        },
      }),
    ],
    [helper, money, t],
  );
  const info: Record<string, GridColumnInfo<Invoice>> = {
    number: { label: t('col.number'), pinned: true },
    issued: { label: t('col.issued') },
    period: { label: t('col.period'), csv: (r) => `${r.period_start ?? ''} – ${r.period_end ?? ''}` },
    total: { label: t('col.total'), align: 'end', csv: (r) => ((r.total_paise ?? 0) / 100).toFixed(2) },
    balance: { label: t('col.balance'), align: 'end', csv: (r) => (balanceOf(r) / 100).toFixed(2) },
    status: { label: t('col.status') },
    due: { label: t('col.due') },
    pdf: { label: t('col.pdf'), csv: () => '' },
  };

  if (!invoices.data) return invoices.isPending ? <PageSkeleton /> : <ApiErrorState error={invoices.error} onRetry={() => void invoices.refetch()} />;
  const open = rows.filter((r) => isPayable(r.status));
  const paidYtd = rows.filter((r) => r.status === 'paid').reduce((a, r) => a + (r.total_paise ?? 0), 0);
  const gstYtd = rows.filter((r) => r.status !== 'void').reduce((a, r) => a + (r.cgst_paise ?? 0) + (r.sgst_paise ?? 0) + (r.igst_paise ?? 0), 0);

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner context="billing" />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <BillingNav />
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label={t('stats.open')} value={money(open.reduce((a, r) => a + balanceOf(r), 0), { compact: true })} hint={t('stats.openHint', { count: open.length })} emphasis={open.length ? 'warning' : undefined} />
        <Stat label={t('stats.paid')} value={money(paidYtd, { compact: true })} />
        <Stat label={t('stats.gst')} value={money(gstYtd, { compact: true })} hint={t('stats.gstHint')} />
      </div>
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState icon={<FileText />} title={t('empty')} description={t('emptyHint')} />
        ) : (
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.id ?? ''}
            label={t('title')}
            urlKey="inv"
            csvName="gst-invoices"
            searchPlaceholder={t('search')}
            facets={[{ columnId: 'status', label: t('col.status'), options: [...new Set(rows.map((r) => r.status ?? ''))].map((s) => ({ value: s, label: ts(s) })) }]}
            onRowClick={(r) => router.push(`/billing/invoices/${r.id}`)}
            bulkActions={(sel, clear) => (
              <Button
                size="xs"
                variant="outline"
                onClick={async () => {
                  const docs = sel.filter((i) => i.status !== 'draft' && i.status !== 'void');
                  for (const i of docs) await api.invoicePdf(i.id ?? '').then((d) => window.open(d.url, '_blank', 'noopener'));
                  toast.success(t('bulkPdf', { count: docs.length }));
                  clear();
                }}
              >
                {t('downloadSelected')}
              </Button>
            )}
          />
        )}
      </Card>
    </div>
  );
}

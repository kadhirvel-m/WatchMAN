'use client';
/**
 * /billing-exceptions — BL-16: bills your billing software flagged (big discount, void, return, manual price, large
 * amount) matched to the counter camera at that moment. Bulk mark reviewed / dismiss is optimistic with Undo.
 * Jewellery tenants only; reviewing needs incidents:write.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { CheckCheck, FileWarning, Flag, PlugZap, Receipt, X } from 'lucide-react';
import { get, listAll, patch } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState } from '@/components/ds/states';
import { useFmt } from '@/features/monitor-shared/format';
import { MonError, StatGrid, VerticalGate, WriteGateBanner, gateHint, useWriteGate } from '@/features/monitor-shared/ui';
import { useUndoable } from '@/features/monitor-shared/use-undoable';

export type BillingException = ResponseOf<'/billing-exceptions', 'get'>['items'][number];
type Row = BillingException & { site: string };
export const EXC_STATUSES = ['new', 'reviewed', 'flagged', 'dismissed'] as const;
export const RULES = ['discount_over', 'void', 'return', 'manual_price', 'amount_over'] as const;
export const excTone = { new: 'info', reviewed: 'success', flagged: 'danger', dismissed: 'neutral' } as const;
type Review = 'reviewed' | 'flagged' | 'dismissed';

/** Patch every cached exceptions list / detail with the new status (optimistic). */
export function applyReview(qc: QueryClient, ids: readonly string[], status: Review) {
  qc.setQueriesData<BillingException[]>({ queryKey: ['billing-exceptions', 'list'] }, (rows) => rows?.map((r) => (ids.includes(r.id) ? { ...r, status } : r)));
  for (const id of ids) qc.setQueryData<BillingException>(['billing-exceptions', 'one', id], (r) => (r ? { ...r, status } : r));
}

export function useReview() {
  return useUndoable<{ ids: string[]; status: Review; note?: string }>({
    keys: () => [['billing-exceptions']],
    apply: (qc, a) => applyReview(qc, a.ids, a.status),
    commit: (a) => Promise.all(a.ids.map((id) => patch('/billing-exceptions/{id}', { params: { id }, body: { status: a.status, ...(a.note ? { note: a.note } : {}) } }))),
  });
}

export function BillingExceptionsView() {
  const t = useTranslations('billingExceptions');
  return (
    <>
      <WriteGateBanner />
      <PageHeader title={t('title')} description={t('description')} />
      <VerticalGate vertical="jewellery">
        <Inner />
      </VerticalGate>
    </>
  );
}

function Inner() {
  const t = useTranslations('billingExceptions');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const locale = useLocale();
  const names = useNames();
  const router = useRouter();
  const gate = useWriteGate('incidents:write');
  const review = useReview();
  const q = useQuery({ queryKey: ['billing-exceptions', 'list'], queryFn: () => listAll((cursor) => get('/billing-exceptions', { query: { cursor, limit: 200 } }), 5) });
  const rows: Row[] = useMemo(() => (q.data ?? []).map((e) => ({ ...e, site: names.site(e.site_id) })), [q.data, names]);
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('bill_no', { id: 'bill', cell: (c) => <Link href={`/billing-exceptions/${c.row.original.id}`} className="font-mono text-xs font-medium hover:underline" data-testid="exception-link" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link> }),
      h.accessor('bill_at', { id: 'when', sortFn: 'datetime', cell: (c) => <span className="tabular-nums">{fmt.dateTime(c.getValue())}</span> }),
      h.accessor('rule_key', { id: 'rule', filterFn: 'inSet', cell: (c) => <span>{t(`rule.${c.getValue() as 'void'}`)}{c.row.original.discount_pct ? <span className="text-muted-foreground"> · {fmt.pct(c.row.original.discount_pct / 100)}</span> : null}</span> }),
      h.accessor('amount_paise', { id: 'amount', cell: (c) => <span className="font-medium tabular-nums">{fmt.inr(c.getValue(), locale)}</span> }),
      h.accessor((r) => r.staff_name ?? '', { id: 'staff' }),
      h.accessor((r) => r.counter ?? '', { id: 'counter' }),
      h.accessor('site', { id: 'site' }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={excTone[c.getValue()]}>{t(`status.${c.getValue()}`)}</Badge> }),
    ],
    [h, fmt, t, locale],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    bill: { label: t('cols.bill'), pinned: true }, when: { label: tg('when'), csv: (r) => r.bill_at }, rule: { label: t('cols.rule'), csv: (r) => r.rule_key }, amount: { label: t('cols.amount'), align: 'end', csv: (r) => r.amount_paise / 100 },
    staff: { label: t('cols.staff') }, counter: { label: t('cols.counter') }, site: { label: tg('site') }, status: { label: tg('status') },
  };
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  const atRisk = rows.filter((r) => r.status === 'new' || r.status === 'flagged').reduce((s, r) => s + r.amount_paise, 0);
  if (q.isSuccess && rows.length === 0) {
    return (
      <Card>
        <EmptyState icon={<PlugZap />} title={t('noErp')} description={t('noErpHint')} action={<Link href="/integrations" className="text-sm font-medium text-primary hover:underline">{t('connect')}</Link>} />
      </Card>
    );
  }
  return (
    <>
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.new')} value={count('new')} loading={q.isPending} icon={<FileWarning />} />
        <Stat label={t('stats.flagged')} value={count('flagged')} loading={q.isPending} icon={<Flag />} />
        <Stat label={t('stats.atRisk')} value={fmt.inr(atRisk, locale)} loading={q.isPending} icon={<Receipt />} hint={t('stats.atRiskHint')} />
        <Stat label={t('stats.reviewed')} value={count('reviewed') + count('dismissed')} loading={q.isPending} icon={<CheckCheck />} />
      </StatGrid>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          loading={q.isPending}
          urlKey="bx"
          csvName="billing-exceptions"
          defaultSort="-when"
          emptyTitle={t('empty')}
          onRowClick={(r) => router.push(`/billing-exceptions/${r.id}`)}
          facets={[
            { columnId: 'status', label: tg('status'), options: EXC_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })) },
            { columnId: 'rule', label: t('cols.rule'), options: RULES.map((s) => ({ value: s, label: t(`rule.${s}`) })) },
          ]}
          bulkActions={(sel, clear) => (
            <>
              <Button size="sm" variant="secondary" disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => { void review.run({ ids: sel.map((r) => r.id), status: 'reviewed' }, t('markedReviewed', { count: sel.length })); clear(); }} data-testid="bulk-reviewed">
                <CheckCheck aria-hidden />
                {t('markReviewed')}
              </Button>
              <Button size="sm" variant="ghost" disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => { void review.run({ ids: sel.map((r) => r.id), status: 'dismissed' }, t('dismissed', { count: sel.length })); clear(); }}>
                <X aria-hidden />
                {t('dismiss')}
              </Button>
            </>
          )}
        />
      )}
    </>
  );
}

'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, Handshake, IndianRupee, Plus, Store, Wallet } from 'lucide-react';
import { formatPaise } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { liveSub, mrrOf, useAllDealers, useAllSubscriptions, useLookups } from '@/features/admin-shared/queries';
import { DEALER_STATUS_TONE, sumBy, useAllCommissions } from './dealer-data';

interface Row {
  id: string;
  name: string;
  city: string;
  status: string;
  rate: number;
  customers: number;
  mrr: number;
  accrued: number;
  paid: number;
  created: string;
  contact: string;
}

export function DealersView() {
  const t = useTranslations('dealersAdmin');
  const tc = useTranslations('common');
  const f = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const { can } = useMe();
  const dealers = useAllDealers();
  const subs = useAllSubscriptions();
  const look = useLookups();
  const comm = useAllCommissions(dealers.data);

  const rows = useMemo<Row[]>(
    () =>
      (dealers.data ?? []).map((d) => {
        const mine = (subs.data ?? []).filter((s) => s.dealer_id === d.id && s.status !== 'cancelled');
        const tenants = new Set(mine.map((s) => s.tenant_id));
        const c = (comm.data ?? []).filter((x) => x.dealer_id === d.id);
        return {
          id: d.id ?? '',
          name: d.name ?? '',
          city: d.state_code ? `${t('state')} ${d.state_code}` : '',
          status: d.status ?? 'active',
          rate: d.default_commission_bps ?? 0,
          customers: tenants.size,
          mrr: [...tenants].reduce((s, tid) => {
            const sub = liveSub(subs.data, tid);
            return s + mrrOf(sub, look.plan(sub?.plan_id));
          }, 0),
          accrued: sumBy(c, 'accrued') + sumBy(c, 'approved'),
          paid: sumBy(c, 'paid'),
          created: d.created_at ?? '',
          contact: [d.contact_email, d.contact_phone_e164].filter(Boolean).join(' · '),
        };
      }),
    [dealers.data, subs.data, comm.data, look, t],
  );

  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('name', {
        id: 'name',
        cell: (c) => (
          <span className="grid min-w-40">
            <Link href={`/admin/dealers/${c.row.original.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
              {c.getValue()}
            </Link>
            <span className="truncate text-xs text-faint">{c.row.original.contact}</span>
          </span>
        ),
      }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={DEALER_STATUS_TONE[c.getValue()] ?? 'neutral'}>{t.has(`status.${c.getValue()}`) ? t(`status.${c.getValue()}`) : c.getValue()}</Badge> }),
      h.accessor('rate', { id: 'rate', cell: (c) => <span className="tabular">{f.number(c.getValue() / 10000, { style: 'percent', maximumFractionDigits: 2 })}</span> }),
      h.accessor('customers', { id: 'customers', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
      h.accessor('mrr', { id: 'mrr', cell: (c) => <span className="tabular">{formatPaise(c.getValue(), locale)}</span> }),
      h.accessor('accrued', { id: 'accrued', cell: (c) => <span className="tabular">{formatPaise(c.getValue(), locale)}</span> }),
      h.accessor('paid', { id: 'paid', cell: (c) => <span className="tabular text-muted-foreground">{formatPaise(c.getValue(), locale)}</span> }),
      h.accessor('created', { id: 'created', sortFn: 'datetime', cell: (c) => <Time value={c.getValue() || null} mode="date" className="whitespace-nowrap text-xs text-muted-foreground" /> }),
    ],
    [h, f, locale, t],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    name: { label: t('cols.name'), pinned: true },
    status: { label: tc('status') },
    rate: { label: t('cols.rate'), align: 'end', csv: (r) => r.rate / 100 },
    customers: { label: t('cols.customers'), align: 'end' },
    mrr: { label: t('cols.mrr'), align: 'end', csv: (r) => (r.mrr / 100).toFixed(2) },
    accrued: { label: t('cols.accrued'), align: 'end', csv: (r) => (r.accrued / 100).toFixed(2) },
    paid: { label: t('cols.paid'), align: 'end', csv: (r) => (r.paid / 100).toFixed(2) },
    created: { label: t('cols.created') },
  };
  const active = rows.filter((r) => r.status === 'active').length;

  return (
    <div data-testid="dealers">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <>
            <Link href="/admin/commissions" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
              <Wallet aria-hidden />
              {t('commissions')}
            </Link>
            {can('admin:dealers') ? (
              <Link href="/admin/dealers/new" className={buttonVariants({ size: 'sm' })}>
                <Plus aria-hidden />
                {t('new')}
              </Link>
            ) : null}
          </>
        }
      />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.dealers')} icon={<Handshake />} loading={dealers.isPending} value={f.number(rows.length)} hint={t('stats.dealersHint', { n: active })} />
        <Stat label={t('stats.customers')} icon={<Store />} loading={dealers.isPending || subs.isPending} value={f.number(rows.reduce((s, r) => s + r.customers, 0))} hint={t('stats.customersHint')} />
        <Stat label={t('stats.mrr')} icon={<IndianRupee />} loading={dealers.isPending || subs.isPending} value={formatPaise(rows.reduce((s, r) => s + r.mrr, 0), locale)} hint={t('stats.mrrHint')} />
        <Stat label={t('stats.owed')} icon={<Wallet />} loading={comm.isPending} value={formatPaise(rows.reduce((s, r) => s + r.accrued, 0), locale)} hint={t('stats.owedHint')} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="dl"
          defaultSort="name"
          pageSize={25}
          csvName="watchman-dealers"
          searchPlaceholder={t('search')}
          loading={dealers.isPending}
          error={dealers.error}
          onRetry={() => void dealers.refetch()}
          emptyTitle={t('empty')}
          onRowClick={(r) => router.push(`/admin/dealers/${r.id}`)}
          facets={[{ columnId: 'status', label: tc('status'), options: ['active', 'suspended', 'terminated'].map((s) => ({ value: s, label: t(`status.${s}`) })) }]}
          bulkActions={(sel, clear) => (
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(sel.map((r) => r.contact).filter(Boolean).join('\n'));
                toast.success(t('copied', { n: sel.length }));
                clear();
              }}
            >
              <Copy aria-hidden />
              {t('copyContacts')}
            </Button>
          )}
        />
      </Card>
    </div>
  );
}

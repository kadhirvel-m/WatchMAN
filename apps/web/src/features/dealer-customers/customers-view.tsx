'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { AlertTriangle, Building2, Clock4, Eye, LifeBuoy, Plus, Store } from 'lucide-react';
import { get } from '@/lib/api/client';
import { asRecord, asString } from '@/lib/api/json';
import type { Site, Tenant } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { Badge, StatusDot } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { DataGrid, gridColumnHelper } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { TENANT_TONE, needsAttention, tenantState, type TenantState } from '@/features/dealer-shared/model';
import { useCustomers } from '@/features/dealer-shared/queries';

export interface CustomerRow {
  tenant: Tenant;
  id: string;
  name: string;
  city: string;
  vertical: string;
  state: TenantState;
  sites: number;
  sitesOnline: number;
  attention: boolean;
  since: string;
}

export const cityOf = (t: Tenant) => asString(asRecord(t.settings).city) || asString(asRecord(t.billing_address).city);

export function useDealerSites(enabled = true) {
  return useQuery({ queryKey: ['sites', 'dealer'], queryFn: () => get('/sites', { query: { limit: 200 } }), select: (p): Site[] => p.items, enabled });
}

const col = gridColumnHelper<CustomerRow>();

export function DealerCustomersList() {
  const t = useTranslations('dealerCustomers');
  const tp = useTranslations('dealerPortal');
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const router = useRouter();
  const { can } = useMe();
  const q = useCustomers();
  const sites = useDealerSites();

  const rows = useMemo<CustomerRow[]>(
    () =>
      (q.data ?? []).map((tn) => {
        const mine = (sites.data ?? []).filter((s) => s.tenant_id === tn.id);
        return {
          tenant: tn,
          id: tn.id ?? '',
          name: tn.name ?? '',
          city: cityOf(tn),
          vertical: tn.vertical === 'logistics' ? 'logistics' : 'jewellery',
          state: tenantState(tn),
          sites: mine.length,
          sitesOnline: mine.filter((s) => s.status === 'active').length,
          attention: needsAttention(tn, now),
          since: tn.created_at ?? '',
        };
      }),
    [q.data, sites.data, now],
  );

  const columns = useMemo(
    () => [
      col.accessor('name', {
        id: 'name',
        cell: (c) => (
          <span className="grid min-w-0">
            <Link href={`/dealer/customers/${c.row.original.id}`} className="truncate font-medium hover:text-primary" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link>
            {c.row.original.attention ? <span className="inline-flex items-center gap-1 text-2xs text-warning"><AlertTriangle className="size-3" aria-hidden /> {t('attention')}</span> : null}
          </span>
        ),
      }),
      col.accessor('vertical', { id: 'vertical', filterFn: 'inSet', cell: (c) => t(`verticals.${c.getValue()}`) }),
      col.accessor('city', { id: 'city', cell: (c) => c.getValue() || '—' }),
      col.accessor('state', {
        id: 'state',
        filterFn: 'inSet',
        cell: (c) => {
          const tn = c.row.original.tenant;
          return (
            <span className="grid justify-items-start gap-0.5">
              <Badge tone={TENANT_TONE[c.getValue()]} size="sm">{t(`statuses.${c.getValue()}`)}</Badge>
              {c.getValue() === 'grace' && tn.grace_until ? <span className="text-2xs text-faint">{tp('graceUntil')} <Time value={tn.grace_until} mode="date" /></span> : null}
              {c.getValue() === 'shadow' && tn.shadow_mode_until ? <span className="text-2xs text-faint">{tp('shadowUntil')} <Time value={tn.shadow_mode_until} mode="date" /></span> : null}
            </span>
          );
        },
      }),
      col.accessor('sites', {
        id: 'sites',
        cell: (c) => (
          <span className="tabular inline-flex items-center gap-1.5">
            <StatusDot tone={c.row.original.sites === 0 ? 'idle' : c.row.original.sitesOnline === c.row.original.sites ? 'online' : 'degraded'} />
            {sites.isPending ? '—' : t('sitesCount', { online: c.row.original.sitesOnline, total: c.getValue() })}
          </span>
        ),
      }),
      col.accessor('since', { id: 'since', cell: (c) => <Time value={c.getValue() || null} mode="date" /> }),
    ],
    [t, tp, sites.isPending],
  );

  const all = rows;
  const attention = all.filter((r) => r.attention).length;
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={can('dealer:onboard') ? <Link href="/dealer/onboard" className={buttonVariants({ size: 'sm' })}><Plus aria-hidden /> {tp('onboard')}</Link> : undefined}
      />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat className="overflow-hidden" label={t('kpi.total')} value={f.number(all.length)} icon={<Store />} loading={q.isPending} />
        <Stat className="overflow-hidden" label={t('kpi.active')} value={f.number(all.filter((r) => r.state === 'active').length)} icon={<Building2 />} loading={q.isPending} />
        <Stat className="overflow-hidden" label={t('kpi.shadow')} value={f.number(all.filter((r) => r.state === 'shadow').length)} icon={<Eye />} loading={q.isPending} hint={t('kpi.shadowHint')} />
        <Stat className="overflow-hidden" label={t('kpi.attention')} value={f.number(attention)} icon={<Clock4 />} loading={q.isPending} emphasis={attention ? 'warning' : undefined} hint={t('kpi.attentionHint')} />
      </section>
      {sites.error && !sites.data ? <p role="status" className="mb-3 rounded-md border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground">{t('sitesPartial')}</p> : null}
      <DataGrid
        data={all}
        columns={columns}
        getRowId={(r) => r.id}
        label={t('title')}
        urlKey="cust"
        csvName="customers"
        defaultSort="name"
        loading={q.isPending}
        error={q.error && !q.data ? q.error : undefined}
        onRetry={() => void q.refetch()}
        searchPlaceholder={t('search')}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        onRowClick={(r) => router.push(`/dealer/customers/${r.id}`)}
        info={{
          name: { label: t('cols.name'), pinned: true },
          vertical: { label: t('cols.vertical'), csv: (r) => t(`verticals.${r.vertical}`) },
          city: { label: t('cols.city') },
          state: { label: t('cols.status'), csv: (r) => t(`statuses.${r.state}`) },
          sites: { label: t('cols.sites'), align: 'end' },
          since: { label: t('cols.since') },
        }}
        facets={[
          { columnId: 'state', label: t('cols.status'), options: (['active', 'shadow', 'grace', 'read_only', 'paused', 'suspended'] as const).map((s) => ({ value: s, label: t(`statuses.${s}`) })) },
          { columnId: 'vertical', label: t('cols.vertical'), options: (['jewellery', 'logistics'] as const).map((v) => ({ value: v, label: t(`verticals.${v}`) })) },
        ]}
        bulkActions={
          can('support:create')
            ? (sel, clear) => (
                <Button size="xs" variant="secondary" onClick={() => { router.push(`/dealer/support?new=1&tenant=${sel[0]?.id ?? ''}`); clear(); }} disabled={sel.length !== 1}>
                  <LifeBuoy aria-hidden /> {t('raiseTicket')}
                </Button>
              )
            : undefined
        }
      />
      <p className="mt-3 text-xs text-faint">{tp('privacyNote')}</p>
    </>
  );
}

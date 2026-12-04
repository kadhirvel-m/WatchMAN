'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, Eye, IndianRupee, Plus, Store, Timer, Users } from 'lucide-react';
import { pickLocale } from '@/lib/api/json';
import { formatPaise } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { Tooltip } from '@/components/ds/tooltip';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { TenantStatusBadge } from '@/features/admin-shared/components';
import { liveSub, mrrOf, tenantCity, useAllSubscriptions, useAllTenants, useLookups } from '@/features/admin-shared/queries';
import type { Tenant } from '@/lib/api/types';
import { TenantStatusDialog } from './tenant-status-dialog';

export const TENANT_STATUSES = ['active', 'shadow', 'grace', 'read_only', 'paused', 'cancelled'] as const;

export interface CustomerRow {
  id: string;
  tenant: Tenant;
  name: string;
  city: string;
  vertical: string;
  status: string;
  plan: string;
  cameras: number;
  mrr: number;
  dealer: string;
  created: string;
  email: string;
}

export function CustomersView() {
  const t = useTranslations('customers');
  const tk = useTranslations('adminKit');
  const tc = useTranslations('common');
  const f = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const { can } = useMe();
  const tenants = useAllTenants();
  const subs = useAllSubscriptions();
  const look = useLookups();

  const rows = useMemo<CustomerRow[]>(
    () =>
      (tenants.data ?? []).map((x) => {
        const sub = liveSub(subs.data, x.id);
        const plan = look.plan(sub?.plan_id);
        return {
          id: x.id ?? '',
          tenant: x,
          name: x.name ?? '',
          city: tenantCity(x),
          vertical: x.vertical ?? 'other',
          status: x.status ?? 'active',
          plan: plan ? pickLocale(plan.name, locale) : '',
          cameras: sub?.quantity ?? 0,
          mrr: mrrOf(sub, plan),
          dealer: look.dealerName(sub?.dealer_id) || '',
          created: x.created_at ?? '',
          email: x.billing_email ?? '',
        };
      }),
    [tenants.data, subs.data, look, locale],
  );

  const count = (s: string) => rows.filter((r) => r.status === s).length;
  const mrr = rows.filter((r) => r.status !== 'cancelled' && r.status !== 'shadow').reduce((a, r) => a + r.mrr, 0);
  const vlabel = (v: string) => (tk.has(`vertical.${v}`) ? tk(`vertical.${v}`) : v);

  const h = useMemo(() => gridColumnHelper<CustomerRow>(), []);
  const columns = useMemo(
    () => [
      h.accessor('name', {
        id: 'name',
        cell: (c) => (
          <span className="grid min-w-44">
            <Link href={`/admin/tenants/${c.row.original.id}`} className="font-medium text-foreground hover:underline" onClick={(e) => e.stopPropagation()}>
              {c.getValue()}
            </Link>
            <span className="text-xs text-faint">{c.row.original.city}</span>
          </span>
        ),
      }),
      h.accessor('vertical', { id: 'vertical', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={c.getValue() === 'logistics' ? 'info' : 'gold'}>{vlabel(c.getValue())}</Badge> }),
      h.accessor('status', {
        id: 'status',
        filterFn: 'inSet',
        cell: (c) => {
          const x = c.row.original.tenant;
          return (
            <span className="grid justify-items-start gap-0.5">
              <TenantStatusBadge status={c.getValue()} />
              {x.status === 'grace' && x.grace_until ? (
                <span className="text-xs text-faint">
                  {t('graceUntil')} <Time value={x.grace_until} mode="date" />
                </span>
              ) : null}
              {x.status === 'shadow' && x.shadow_mode_until ? (
                <span className="text-xs text-faint">
                  {t('shadowUntil')} <Time value={x.shadow_mode_until} mode="date" />
                </span>
              ) : null}
              {x.status_override && x.status_reason ? (
                <span className="block max-w-56 truncate text-xs text-muted-foreground" title={x.status_reason}>
                  {t('manual', { reason: x.status_reason })}
                </span>
              ) : null}
            </span>
          );
        },
      }),
      h.accessor('plan', { id: 'plan', cell: (c) => c.getValue() || <span className="text-faint">—</span> }),
      h.accessor('cameras', { id: 'cameras', cell: (c) => <span className="tabular">{c.getValue() || '—'}</span> }),
      h.accessor('mrr', { id: 'mrr', cell: (c) => <span className="tabular">{c.getValue() ? formatPaise(c.getValue(), locale) : '—'}</span> }),
      h.accessor('dealer', { id: 'dealer', filterFn: 'inSet', cell: (c) => c.getValue() || <span className="text-faint">{t('direct')}</span> }),
      h.accessor('created', { id: 'created', sortFn: 'datetime', cell: (c) => <Time value={c.getValue() || null} mode="date" className="whitespace-nowrap text-xs text-muted-foreground" /> }),
      h.display({
        id: 'actions',
        cell: (c) => (
          <span className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            {can('admin:tenant_status') ? <TenantStatusDialog tenant={c.row.original.tenant} /> : null}
            {can('admin:impersonate') ? (
              <Tooltip content={t('viewAsFor', { name: c.row.original.name })}>
                <Link href={`/admin/view-as?tenant=${c.row.original.id}`} aria-label={t('viewAsFor', { name: c.row.original.name })} className={buttonVariants({ variant: 'ghost', size: 'sm', className: 'size-8 px-0' })}>
                  <Eye aria-hidden />
                </Link>
              </Tooltip>
            ) : null}
          </span>
        ),
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [h, locale, can],
  );

  const info: Record<string, GridColumnInfo<CustomerRow>> = {
    name: { label: t('cols.name'), pinned: true, csv: (r) => r.name },
    vertical: { label: t('cols.vertical'), csv: (r) => r.vertical },
    status: { label: tc('status'), csv: (r) => r.status },
    plan: { label: t('cols.plan') },
    cameras: { label: t('cols.cameras'), align: 'end' },
    mrr: { label: t('cols.mrr'), align: 'end', csv: (r) => (r.mrr / 100).toFixed(2) },
    dealer: { label: t('cols.dealer') },
    created: { label: t('cols.created') },
    actions: { label: tc('actions'), pinned: true, align: 'end', csv: () => null },
  };
  const dealers = [...new Set(rows.map((r) => r.dealer).filter(Boolean))];

  return (
    <div data-testid="customers">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          can('admin:tenants') ? (
            <Link href="/admin/tenants/new" className={buttonVariants({ size: 'sm' })}>
              <Plus aria-hidden />
              {t('new')}
            </Link>
          ) : null
        }
      />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.customers')} icon={<Store />} loading={tenants.isPending} value={f.number(rows.length)} hint={t('stats.customersHint', { active: count('active') })} />
        <Stat label={t('stats.mrr')} icon={<IndianRupee />} loading={tenants.isPending || subs.isPending} value={formatPaise(mrr, locale)} hint={t('stats.mrrHint')} />
        <Stat label={t('stats.dunning')} icon={<Timer />} loading={tenants.isPending} value={f.number(count('grace') + count('read_only') + count('paused'))} emphasis={count('paused') ? 'danger' : count('grace') ? 'warning' : undefined} hint={t('stats.dunningHint', { grace: count('grace'), ro: count('read_only'), paused: count('paused') })} />
        <Stat label={t('stats.shadow')} icon={<Users />} loading={tenants.isPending} value={f.number(count('shadow'))} hint={t('stats.shadowHint')} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="cu"
          defaultSort="name"
          pageSize={25}
          csvName="watchman-customers"
          searchPlaceholder={t('search')}
          loading={tenants.isPending}
          error={tenants.error}
          onRetry={() => void tenants.refetch()}
          emptyTitle={t('empty')}
          onRowClick={(r) => router.push(`/admin/tenants/${r.id}`)}
          facets={[
            { columnId: 'status', label: tc('status'), options: TENANT_STATUSES.map((s) => ({ value: s, label: tk(`tenantStatus.${s}`) })) },
            { columnId: 'vertical', label: t('cols.vertical'), options: ['jewellery', 'logistics'].map((v) => ({ value: v, label: vlabel(v) })) },
            { columnId: 'dealer', label: t('cols.dealer'), options: dealers.map((d) => ({ value: d, label: d })) },
          ]}
          bulkActions={(sel, clear) => (
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                const emails = sel.map((r) => r.email).filter(Boolean).join(', ');
                void navigator.clipboard?.writeText(emails);
                toast.success(t('copiedEmails', { n: sel.filter((r) => r.email).length }));
                clear();
              }}
            >
              <Copy aria-hidden />
              {t('copyEmails')}
            </Button>
          )}
        />
      </Card>
    </div>
  );
}

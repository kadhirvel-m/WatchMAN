'use client';
import { useMemo } from 'react';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { Boxes, Cable, Camera, Construction, Network, PackageCheck, Plug, RotateCcw, Router, Server, Wrench } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { Badge, StatusDot } from '@/components/ds/badge';
import { Card, CardHeader } from '@/components/ds/card';
import { DataGrid, gridColumnHelper } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, Skeleton } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { Time } from '@/components/common/time';
import { useConnectors, useCustomers, useInventory } from '@/features/dealer-shared/queries';
import { useDealerSites } from '@/features/dealer-customers/customers-view';

type Item = ResponseOf<'/inventory', 'get'>['items'][number];
type Conn = ResponseOf<'/site-connectors', 'get'>['items'][number];
export const KIND_ICON = { connector: Router, nvr: Server, camera: Camera, poe_switch: Network, cable: Cable, other: Boxes } as const;
const STATUS_TONE = { in_stock: 'neutral', assigned: 'info', installed: 'success', rma: 'warning' } as const;
const notBuilt = (e: unknown) => e instanceof ApiError && e.status === 501;
const icol = gridColumnHelper<Item>();
const ccol = gridColumnHelper<Conn>();

export function DealerDevices() {
  const t = useTranslations('inventory');
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const inv = useInventory();
  const conns = useConnectors();
  const customers = useCustomers();
  const sites = useDealerSites();
  const items = useMemo(() => inv.data ?? [], [inv.data]);
  const siteName = (id: string | null | undefined) => sites.data?.find((s) => s.id === id)?.name ?? null;
  const custName = (id: string | null | undefined) => customers.data?.find((c) => c.id === id)?.name ?? null;

  const icols = useMemo(
    () => [
      icol.accessor('name', { id: 'name', cell: (c) => { const I = KIND_ICON[c.row.original.kind]; return <span className="flex min-w-0 items-center gap-2"><I className="size-4 shrink-0 text-faint" aria-hidden /><span className="grid min-w-0"><span className="truncate font-medium">{c.getValue()}</span><span className="font-mono text-2xs text-faint">{c.row.original.sku}</span></span></span>; } }),
      icol.accessor('kind', { id: 'kind', filterFn: 'inSet', cell: (c) => t(`kinds.${c.getValue()}`) }),
      icol.accessor((r) => r.serial ?? '', { id: 'serial', cell: (c) => (c.getValue() ? <span className="font-mono text-xs">{c.getValue()}</span> : <span className="text-faint">{t('noSerial')}</span>) }),
      icol.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={STATUS_TONE[c.getValue()]}>{t(`statuses.${c.getValue()}`)}</Badge> }),
      icol.accessor((r) => (r.site_id ? [custName(r.tenant_id), siteName(r.site_id)].filter(Boolean).join(' · ') : r.technician_id ? t('withTech') : t('warehouse')), { id: 'where' }),
      icol.accessor('updated_at', { id: 'updated', cell: (c) => <Time value={c.getValue()} mode="relative" /> }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- names resolve from cached lists
    [t, sites.data, customers.data],
  );
  const ccols = useMemo(
    () => [
      ccol.accessor((r) => r.serial ?? '', { id: 'serial', cell: (c) => <span className="font-mono text-xs">{c.getValue() || '—'}</span> }),
      ccol.accessor((r) => custName(r.tenant_id) ?? '—', { id: 'customer' }),
      ccol.accessor((r) => siteName(r.site_id) ?? '—', { id: 'site' }),
      ccol.accessor((r) => r.status ?? 'pending', { id: 'status', filterFn: 'inSet', cell: (c) => <span className="inline-flex items-center gap-1.5"><StatusDot tone={c.getValue() === 'online' ? 'online' : c.getValue() === 'offline' ? 'offline' : 'idle'} />{t.has(`connStatus.${c.getValue()}`) ? t(`connStatus.${c.getValue()}`) : c.getValue()}</span> }),
      ccol.accessor((r) => r.last_handshake_at ?? '', { id: 'handshake', cell: (c) => { const v = c.getValue(); const stale = v && now - Date.parse(v) > 10 * 60_000; return <span className={stale ? 'text-warning' : undefined}><Time value={v || null} mode="relative" /></span>; } }),
      ccol.accessor((r) => r.tunnel_ip ?? '', { id: 'ip', cell: (c) => <span className="font-mono text-xs">{c.getValue() || '—'}</span> }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- names resolve from cached lists
    [t, now, sites.data, customers.data],
  );

  const count = (s: Item['status']) => items.filter((i) => i.status === s).length;
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      {notBuilt(inv.error) ? (
        <Card className="mb-4"><EmptyState icon={<Construction />} title={t('notBuilt')} description={t('notBuiltHint')} /></Card>
      ) : (
        <section aria-label={t('summary')} className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat className="overflow-hidden" label={t('statuses.in_stock')} value={f.number(count('in_stock'))} icon={<Boxes />} loading={inv.isPending} />
          <Stat className="overflow-hidden" label={t('statuses.assigned')} value={f.number(count('assigned'))} icon={<Wrench />} loading={inv.isPending} hint={t('assignedHint')} />
          <Stat className="overflow-hidden" label={t('statuses.installed')} value={f.number(count('installed'))} icon={<PackageCheck />} loading={inv.isPending} />
          <Stat className="overflow-hidden" label={t('statuses.rma')} value={f.number(count('rma'))} icon={<RotateCcw />} loading={inv.isPending} emphasis={count('rma') ? 'warning' : undefined} hint={t('rmaHint')} />
        </section>
      )}
      <Tabs defaultValue="stock">
        <TabsList aria-label={t('tabsLabel')}>
          <TabsTrigger value="stock" count={items.length}>{t('tabs.stock')}</TabsTrigger>
          <TabsTrigger value="connectors" count={conns.data?.length}>{t('tabs.connectors')}</TabsTrigger>
        </TabsList>
        <TabsContent value="stock">
          {notBuilt(inv.error) ? null : (
            <DataGrid
              data={items}
              columns={icols}
              getRowId={(r) => r.id}
              label={t('tabs.stock')}
              urlKey="inv"
              csvName="stock"
              loading={inv.isPending}
              error={inv.error && !inv.data ? inv.error : undefined}
              onRetry={() => void inv.refetch()}
              emptyTitle={t('empty')}
              emptyDescription={t('emptyHint')}
              info={{ name: { label: t('cols.item'), pinned: true }, kind: { label: t('cols.kind') }, serial: { label: t('cols.serial') }, status: { label: t('cols.status'), csv: (r) => t(`statuses.${r.status}`) }, where: { label: t('cols.where') }, updated: { label: t('cols.updated') } }}
              facets={[
                { columnId: 'status', label: t('cols.status'), options: (['in_stock', 'assigned', 'installed', 'rma'] as const).map((s) => ({ value: s, label: t(`statuses.${s}`) })) },
                { columnId: 'kind', label: t('cols.kind'), options: (['connector', 'nvr', 'camera', 'poe_switch', 'cable', 'other'] as const).map((s) => ({ value: s, label: t(`kinds.${s}`) })) },
              ]}
            />
          )}
        </TabsContent>
        <TabsContent value="connectors">
          {conns.isPending ? <Skeleton className="h-40 rounded-xl" /> : conns.error && !conns.data ? <ErrorState error={conns.error} onRetry={() => void conns.refetch()} /> : (
            <Card>
              <CardHeader title={t('tabs.connectors')} description={t('connectorsHint')} icon={<Plug />} />
              <div className="px-2 pb-2">
                <DataGrid
                  data={conns.data ?? []}
                  columns={ccols}
                  getRowId={(r) => r.id ?? r.serial ?? ''}
                  label={t('tabs.connectors')}
                  csvName="connectors"
                  emptyTitle={t('noConnectors')}
                  info={{ serial: { label: t('cols.serial'), pinned: true }, customer: { label: t('cols.customer') }, site: { label: t('cols.site') }, status: { label: t('cols.status') }, handshake: { label: t('cols.handshake') }, ip: { label: t('cols.ip') } }}
                  facets={[{ columnId: 'status', label: t('cols.status'), options: ['online', 'offline', 'pending'].map((s) => ({ value: s, label: t(`connStatus.${s}`) })) }]}
                />
              </div>
            </Card>
          )}
        </TabsContent>
      </Tabs>
      <p className="mt-3 text-xs text-faint">{t('footnote')}</p>
    </>
  );
}

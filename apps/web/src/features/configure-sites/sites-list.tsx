'use client';
/** Sites list (/sites): fleet KPIs, data grid with status / kind / connection facets, bulk pause / resume, CSV. */
import { useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Building2, Camera, CirclePause, CirclePlay, MapPin, Plus, Wifi, WifiOff } from 'lucide-react';
import { patch } from '@/lib/api/client';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { Stat } from '@/components/ds/stat';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { Time } from '@/components/common/time';
import { useCameraList, useSiteConnectors, useSiteList } from '@/features/configure-shared/queries';
import { LinkButton, StatusBadge, useWriteAccess, WriteGuard } from '@/features/configure-shared/ui';
import { addressLine, openNow, readHours, type Site } from './site-model';

interface Row {
  id: string;
  name: string;
  code: string;
  kind: string;
  status: string;
  connection: string;
  city: string;
  online: number;
  total: number;
  health: 'healthy' | 'degraded' | 'offline' | 'unknown';
  connector: string;
  open: boolean;
  updated: string | null;
  site: Site;
}

export function SitesList() {
  const t = useTranslations('siteSetup');
  const tc = useTranslations('cfgCommon');
  const router = useRouter();
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const access = useWriteAccess('sites:write');
  const sites = useSiteList();
  const cams = useCameraList();
  const conns = useSiteConnectors();

  const rows = useMemo<Row[]>(() => {
    return (sites.data ?? [])
      .filter((s) => s.id && s.status !== 'decommissioned')
      .map((s) => {
        const sc = (cams.data ?? []).filter((c) => c.site_id === s.id);
        const online = sc.filter((c) => c.status === 'online').length;
        const conn = (conns.data ?? []).find((c) => c.site_id === s.id);
        const health: Row['health'] = !sc.length ? 'unknown' : online === 0 ? 'offline' : online < sc.length ? 'degraded' : 'healthy';
        return {
          id: s.id!, name: s.name ?? '', code: s.code ?? '', kind: s.kind ?? 'shop', status: s.status ?? 'active', connection: s.connection_mode ?? 'connector',
          city: addressLine(s.address), online, total: sc.length, health, connector: conn?.status ?? (s.connection_mode === 'connector' ? 'unknown' : '—'),
          open: openNow(readHours(s.business_hours), s.timezone ?? 'Asia/Kolkata'), updated: s.updated_at ?? null, site: s,
        };
      });
  }, [sites.data, cams.data, conns.data]);

  const bulk = useMutation({
    mutationFn: async ({ ids, status }: { ids: Row[]; status: 'paused' | 'active' }) => {
      for (const r of ids) await patch('/sites/{id}', { params: { id: r.id }, body: { status }, headers: r.site.config_version ? { 'If-Match': String(r.site.config_version) } : {} });
      return ids.length;
    },
    onSuccess: (n, v) => {
      void qc.invalidateQueries({ queryKey: ['sites'] });
      toast.success(v.status === 'paused' ? t('bulkPaused', { count: n }) : t('bulkResumed', { count: n }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const helper = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      helper.accessor('name', {
        id: 'name',
        cell: (c) => (
          <Link href={`/sites/${c.row.original.id}`} className="grid min-w-0 outline-none hover:underline focus-visible:underline" onClick={(e) => e.stopPropagation()}>
            <span className="truncate font-medium">{c.getValue()}</span>
            <span className="truncate text-[11px] text-muted-foreground"><span className="font-mono">{c.row.original.code}</span> · {c.row.original.city}</span>
          </Link>
        ),
      }),
      helper.accessor('health', { id: 'health', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue()} label={t(`health.${c.getValue()}`)} size="sm" /> }),
      helper.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue()} label={t(`statuses.${c.getValue()}`)} size="sm" /> }),
      helper.accessor('online', {
        id: 'cameras',
        cell: (c) => (
          <div className="grid min-w-24 gap-1">
            <span className="text-xs tabular">{t('camsOnline', { online: c.getValue(), total: c.row.original.total })}</span>
            <Progress value={c.row.original.total ? (c.getValue() / c.row.original.total) * 100 : 0} label={t('camsOnline', { online: c.getValue(), total: c.row.original.total })} size="sm" tone={c.row.original.health === 'healthy' ? 'success' : c.row.original.health === 'offline' ? 'danger' : 'warning'} />
          </div>
        ),
      }),
      helper.accessor('kind', { id: 'kind', filterFn: 'inSet', cell: (c) => t(`kinds.${c.getValue()}`) }),
      helper.accessor('connection', { id: 'connection', filterFn: 'inSet', cell: (c) => (
        <span className="flex items-center gap-1.5 text-xs">
          {c.row.original.connector === 'offline' ? <WifiOff className="size-3.5 text-destructive" aria-hidden /> : <Wifi className="size-3.5 text-muted-foreground" aria-hidden />}
          {t(`modes.${c.getValue()}.title`)}
        </span>
      ) }),
      helper.accessor('open', { id: 'open', cell: (c) => <Badge tone={c.getValue() ? 'success' : 'neutral'} size="sm">{c.getValue() ? t('openNow') : t('closedNow')}</Badge> }),
      helper.accessor('updated', { id: 'updated', cell: (c) => <Time value={c.getValue()} mode="relative" className="text-xs text-muted-foreground" /> }),
    ],
    [helper, t],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    name: { label: tc('name'), pinned: true, csv: (r) => `${r.name} (${r.code})` },
    health: { label: t('cols.health'), csv: (r) => r.health },
    status: { label: tc('status'), csv: (r) => r.status },
    cameras: { label: tc('cameras'), csv: (r) => `${r.online}/${r.total}` },
    kind: { label: t('cols.kind') },
    connection: { label: t('cols.connection') },
    open: { label: t('cols.open'), csv: (r) => (r.open ? 'open' : 'closed') },
    updated: { label: tc('updated'), align: 'end' },
  };

  const totals = useMemo(() => ({
    sites: rows.length,
    healthy: rows.filter((r) => r.health === 'healthy').length,
    attention: rows.filter((r) => r.health === 'degraded' || r.health === 'offline').length,
    online: rows.reduce((a, r) => a + r.online, 0),
    cams: rows.reduce((a, r) => a + r.total, 0),
    onboarding: rows.filter((r) => r.status === 'onboarding' || r.status === 'shadow').length,
  }), [rows]);

  return (
    <>
      <PageHeader
        title={t('listTitle')}
        description={t('listSubtitle')}
        actions={
          <WriteGuard reason={access.reason}>
            {(d) => (d ? <Button disabled><Plus aria-hidden />{t('add')}</Button> : <LinkButton href="/sites/new" variant="primary" size="md" data-testid="add-site"><Plus aria-hidden />{t('add')}</LinkButton>)}
          </WriteGuard>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.sites')} value={totals.sites} icon={<Building2 />} loading={sites.isPending} hint={totals.onboarding ? t('kpi.onboarding', { count: totals.onboarding }) : undefined} />
        <Stat label={t('kpi.healthy')} value={totals.healthy} icon={<MapPin />} loading={sites.isPending || cams.isPending} />
        <Stat label={t('kpi.attention')} value={totals.attention} icon={<WifiOff />} loading={sites.isPending || cams.isPending} emphasis={totals.attention > 0 ? 'warning' : undefined} />
        <Stat label={t('kpi.cameras')} value={`${totals.online}/${totals.cams}`} icon={<Camera />} loading={cams.isPending} />
      </div>
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={t('listTitle')}
        urlKey="sites"
        csvName="sites"
        loading={sites.isPending}
        error={sites.error}
        onRetry={() => void sites.refetch()}
        searchPlaceholder={t('search')}
        emptyTitle={t('empty')}
        emptyDescription={access.allowed ? t('emptyHint') : undefined}
        onRowClick={(r) => router.push(`/sites/${r.id}`)}
        facets={[
          { columnId: 'health', label: t('cols.health'), options: (['healthy', 'degraded', 'offline', 'unknown'] as const).map((v) => ({ value: v, label: t(`health.${v}`) })) },
          { columnId: 'status', label: tc('status'), options: (['onboarding', 'shadow', 'active', 'paused'] as const).map((v) => ({ value: v, label: t(`statuses.${v}`) })) },
          { columnId: 'kind', label: t('cols.kind'), options: (['shop', 'showroom', 'warehouse', 'yard', 'hub', 'office', 'workshop'] as const).map((v) => ({ value: v, label: t(`kinds.${v}`) })) },
          { columnId: 'connection', label: t('cols.connection'), options: (['connector', 'port_forward', 'direct_fibre'] as const).map((v) => ({ value: v, label: t(`modes.${v}.title`) })) },
        ]}
        bulkActions={
          access.allowed
            ? (sel, clear) => (
                <>
                  <Button size="sm" variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ ids: sel, status: 'paused' }, { onSuccess: clear })}><CirclePause aria-hidden />{t('pause')}</Button>
                  <Button size="sm" variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ ids: sel, status: 'active' }, { onSuccess: clear })}><CirclePlay aria-hidden />{t('resume')}</Button>
                </>
              )
            : undefined
        }
      />
    </>
  );
}

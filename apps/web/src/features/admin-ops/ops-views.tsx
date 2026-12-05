'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ChevronDown, Cpu, Inbox, MessageCircle, Phone, RotateCcw, Send, Server, Video } from 'lucide-react';
import { api, get, listAll } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { Badge, StatusDot } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { ChartLegend, DonutChart } from '@/components/ds/charts';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { LiveStamp, Meter, PanelCard, ReasonDialog, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { CAMERA_STATE, CAMERA_STATES, CameraStateBadge } from '@/features/admin-shared/camera-state';
import { useAllCameras, useAllSites, useLookups } from '@/features/admin-shared/queries';
import { useCapacity } from './health-view';
import { DLQ_PREFIX_RE, backlogTone, bytes, deliveryStats, shardOf, type Dlq } from './ops-data';

const useFleet = () => useQuery({ queryKey: ['admin', 'stream-fleet'], queryFn: () => get('/admin/stream-fleet'), refetchInterval: 15_000 });

// ---------------------------------------------------------------------------------------------------------------
// DLQ
// ---------------------------------------------------------------------------------------------------------------
export function DlqView() {
  const t = useTranslations('dlq');
  const f = useFormatter();
  const qc = useQueryClient();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:health') && online;
  const look = useLookups();
  const q = useQuery({ queryKey: ['admin', 'dlq'], queryFn: () => get('/admin/dlq'), refetchInterval: 15_000 });
  const [open, setOpen] = useState<string | null>(null);
  const [prefix, setPrefix] = useState('wm.');
  const validPrefix = DLQ_PREFIX_RE.test(prefix.trim());
  const replay = useMutation({
    mutationFn: (origin_prefix: string) => api.admin.replayDlq({ origin_prefix }),
    onSuccess: (r) => {
      toast.success(t('replayed', { n: r.replayed }));
      void qc.invalidateQueries({ queryKey: ['admin', 'dlq'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'health'] });
    },
  });
  const subjects = q.data?.subjects ?? [];
  return (
    <div data-testid="dlq">
      <PageHeader title={t('title')} description={t('subtitle')} meta={<LiveStamp at={q.dataUpdatedAt || null} onRefresh={() => void q.refetch()} refreshing={q.isFetching} />} />
      <WriteGuard canWrite={can('admin:health')} className="mb-4" />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3">
        <Stat label={t('stats.total')} icon={<Inbox />} loading={q.isPending} value={f.number(q.data?.total ?? 0)} hint={t('stats.subjects', { n: subjects.length })} />
        <Stat label={t('stats.oldest')} loading={q.isPending} value={subjects.length ? <Time value={subjects.map((s) => s.oldest_at ?? '').filter(Boolean).sort()[0] ?? null} mode="relative" /> : '—'} hint={t('stats.oldestHint')} />
        <Stat label={t('stats.attempts')} loading={q.isPending} value="8" hint={t('stats.attemptsHint')} />
      </section>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[2fr_1fr]">
        <PanelCard title={t('subjects')} query={q} bodyClassName="p-0">
          {subjects.length === 0 ? (
            <EmptyState title={t('empty')} description={t('emptyHint')} />
          ) : (
            <ul className="divide-y divide-border">
              {subjects.map((s: Dlq['subjects'][number]) => {
                const expanded = open === s.subject;
                const pid = `dlq-${s.subject.replace(/\W/g, '-')}`;
                return (
                  <li key={s.subject} className="grid gap-2 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-start" aria-expanded={expanded} aria-controls={pid} onClick={() => setOpen(expanded ? null : s.subject)}>
                        <ChevronDown aria-hidden className={cn('size-4 shrink-0 transition-transform', expanded ? '' : '-rotate-90 rtl:rotate-90')} />
                        <span className="truncate font-mono text-[13px] font-medium">{s.origin}</span>
                        <Badge size="sm" tone="warning">{f.number(s.count)}</Badge>
                      </button>
                      <ReasonDialog
                        trigger={<Button size="sm" variant="secondary" disabled={!canWrite} data-testid="dlq-replay"><RotateCcw aria-hidden />{t('replay')}</Button>}
                        title={t('replayTitle', { subject: s.origin, n: s.count })}
                        description={t('replayHint')}
                        confirmLabel={t('replay')}
                        tone="default"
                        onConfirm={() => replay.mutateAsync(s.origin)}
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">{s.last_error ?? '—'} · {t('newest')} <Time value={s.newest_at ?? null} mode="relative" /></p>
                    {expanded ? (
                      <div id={pid}>
                        <Table label={t('samples', { subject: s.origin })}>
                          <THead><TR><TH>{t('seq')}</TH><TH>{t('customer')}</TH><TH>{t('received')}</TH><TH className="text-end">{t('attempts')}</TH><TH>{t('payload')}</TH></TR></THead>
                          <TBody>
                            {s.samples.map((x) => (
                              <TR key={x.seq}>
                                <TD className="tabular font-mono text-xs">{x.seq}</TD>
                                <TD className="text-xs">{look.tenantName(x.tenant_id) || '—'}</TD>
                                <TD><Time value={x.received_at} mode="relative" className="whitespace-nowrap text-xs" /></TD>
                                <TD className="tabular text-end">{x.attempts}</TD>
                                <TD><code className="block max-w-xs truncate text-2xs text-muted-foreground" title={x.preview}>{x.preview}</code><span className="text-2xs text-destructive">{x.error}</span></TD>
                              </TR>
                            ))}
                          </TBody>
                        </Table>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </PanelCard>
        <PanelCard title={t('byPrefix')} description={t('byPrefixHint')}>
          <form noValidate className="grid gap-3" onSubmit={(e) => e.preventDefault()}>
            <Field label={t('prefix')} hint={t('prefixHint')} error={prefix && !validPrefix ? t('prefixError') : undefined}>
              {(p) => <Input {...p} value={prefix} onChange={(e) => setPrefix(e.target.value)} className="font-mono" spellCheck={false} disabled={!canWrite} />}
            </Field>
            <ReasonDialog
              trigger={<Button type="button" disabled={!canWrite || !validPrefix}><RotateCcw aria-hidden />{t('replayPrefix')}</Button>}
              title={t('replayTitle', { subject: prefix, n: subjects.filter((s) => s.origin.startsWith(prefix.trim())).reduce((a, s) => a + s.count, 0) })}
              description={t('replayHint')}
              confirmLabel={t('replay')}
              confirmPhrase="REPLAY"
              onConfirm={() => replay.mutateAsync(prefix.trim())}
            />
          </form>
        </PanelCard>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Capacity
// ---------------------------------------------------------------------------------------------------------------
export function CapacityView() {
  const t = useTranslations('capacity');
  const th = useTranslations('systemHealth');
  const f = useFormatter();
  const c = useCapacity();
  const fleet = useFleet();
  const gpus = c.data?.gpus.status === 'ok' ? c.data.gpus.items : [];
  const shards = fleet.data?.shards ?? [];
  const avgUtil = gpus.length ? gpus.reduce((s, g) => s + (g.util_percent ?? 0), 0) / gpus.length : null;
  const camsPerShard = shards.length ? Math.max(...shards.map((s) => s.cameras)) : 0;
  const unavailable = (s: string) => (s === 'unavailable' ? th('capacityUnavailable') : th('capacityNoData'));
  return (
    <div data-testid="capacity-view">
      <PageHeader title={t('title')} description={t('subtitle')} meta={<LiveStamp at={c.dataUpdatedAt || null} onRefresh={() => { void c.refetch(); void fleet.refetch(); }} refreshing={c.isFetching} />} />
      {c.data?.status === 'unavailable' ? <p role="status" className="mb-4 rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning">{th('capacityDown', { reason: c.data.reason ?? '' })}</p> : null}
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.gpu')} icon={<Cpu />} loading={c.isPending} value={avgUtil === null ? '—' : `${f.number(avgUtil, { maximumFractionDigits: 1 })}%`} hint={t('stats.gpuHint', { n: gpus.length })} />
        <Stat label={t('stats.shards')} icon={<Server />} loading={fleet.isPending} value={f.number(shards.length)} hint={t('stats.shardsHint', { n: shards.filter((s) => s.status !== 'ok').length })} />
        <Stat label={t('stats.perNode')} icon={<Video />} loading={fleet.isPending} value={f.number(camsPerShard)} hint={t('stats.perNodeHint', { max: 64 })} />
        <Stat label={t('stats.backlog')} loading={c.isPending} value={c.data?.queues.status === 'ok' ? f.number(c.data.queues.items.reduce((s, x) => s + x.pending, 0)) : '—'} hint={t('stats.backlogHint')} />
      </section>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <PanelCard title={th('gpus')} icon={<Cpu />} query={c}>
          {c.data && c.data.gpus.status !== 'ok' ? <p className="text-sm text-muted-foreground">{unavailable(c.data.gpus.status)}</p> : (
            <ul className="grid gap-4">
              {gpus.map((g) => (
                <li key={`${g.host}/${g.gpu}`} className="grid gap-1.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <span><span className="font-mono">{g.host} #{g.gpu}</span> <span className="text-xs text-muted-foreground">{g.model}</span></span>
                    <span className="tabular text-xs text-muted-foreground">{g.temp_c != null ? `${g.temp_c} °C` : ''}</span>
                  </div>
                  <div className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs"><span className="text-muted-foreground">{th('gpuUtil')}</span><Meter value={g.util_percent} label={t('utilFor', { gpu: `${g.host} #${g.gpu}` })} warnAt={70} dangerAt={90} /></div>
                  <div className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs"><span className="text-muted-foreground">{th('gpuMem')}</span><Meter value={g.mem_used_mib != null && g.mem_total_mib ? (g.mem_used_mib / g.mem_total_mib) * 100 : null} label={t('memFor', { gpu: `${g.host} #${g.gpu}` })} warnAt={80} dangerAt={92} /></div>
                </li>
              ))}
            </ul>
          )}
        </PanelCard>
        <PanelCard title={t('shards')} description={t('shardsHint')} icon={<Server />} query={fleet} bodyClassName="p-0">
          <Table label={t('shards')}>
            <THead><TR><TH>{t('node')}</TH><TH>{t('state')}</TH><TH className="text-end">{t('cameras')}</TH><TH>{t('cpu')}</TH><TH className="text-end">{t('mem')}</TH><TH className="text-end">{t('spool')}</TH></TR></THead>
            <TBody>
              {shards.map((s) => (
                <TR key={s.index}>
                  <TD><span className="font-mono text-xs">{s.instance}</span><span className="block text-2xs text-faint">v{s.version}</span></TD>
                  <TD><Badge size="sm" tone={s.status === 'ok' ? 'success' : s.status === 'degraded' ? 'warning' : 'danger'}>{t(`shardState.${s.status}`)}</Badge></TD>
                  <TD className="tabular text-end">{s.cameras_online}/{s.cameras}</TD>
                  <TD className="min-w-28"><Meter value={s.cpu_percent} label={t('cpuFor', { node: s.instance })} /></TD>
                  <TD className="tabular text-end text-xs">{s.mem_mib != null ? `${f.number(s.mem_mib)} MiB` : '—'}</TD>
                  <TD className="tabular text-end text-xs">{s.spool_bytes ? <Badge size="sm" tone="warning">{bytes(s.spool_bytes)}</Badge> : bytes(s.spool_bytes)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </PanelCard>
        <PanelCard title={th('backlog')} query={c} className="xl:col-span-2" bodyClassName="p-0">
          {c.data && c.data.queues.status !== 'ok' ? <p className="p-4 text-sm text-muted-foreground">{unavailable(c.data.queues.status)}</p> : (
            <Table label={th('backlog')}>
              <THead><TR><TH>{th('consumer')}</TH><TH>{th('stream')}</TH><TH className="text-end">{th('pending')}</TH><TH className="text-end">{th('ackPending')}</TH></TR></THead>
              <TBody>
                {(c.data?.queues.items ?? []).map((x) => (
                  <TR key={`${x.stream}/${x.consumer}`}>
                    <TD className="font-mono text-xs">{x.consumer}</TD>
                    <TD className="font-mono text-xs text-muted-foreground">{x.stream}</TD>
                    <TD className="tabular text-end"><Badge size="sm" tone={backlogTone(x.pending)}>{f.number(x.pending)}</Badge></TD>
                    <TD className="tabular text-end">{x.ack_pending ?? '—'}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </PanelCard>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t('source', { source: c.data?.source ?? 'Prometheus' })} · <Link href="/admin/stream-fleet" className="underline">{t('fleetLink')}</Link></p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Stream fleet
// ---------------------------------------------------------------------------------------------------------------
interface CamRow {
  id: string;
  name: string;
  tenant: string;
  tenantId: string;
  site: string;
  status: string;
  code: string;
  reason: string;
  lastFrame: string;
  shard: string;
  resolution: string;
}

const STATE_COLOR: Record<string, string> = { online: 'var(--success)', degraded: 'var(--warning)', tampered: 'var(--destructive)', auth_failed: 'var(--chart-4)', unreachable: 'var(--chart-5)', offline: 'var(--muted-foreground)' };

export function StreamFleetView() {
  const t = useTranslations('streamFleet');
  const tk = useTranslations('adminKit.camera');
  const f = useFormatter();
  const fleet = useFleet();
  const cams = useAllCameras();
  const sites = useAllSites();
  const look = useLookups();
  const shards = useMemo(() => fleet.data?.shards ?? [], [fleet.data]);
  const rows = useMemo<CamRow[]>(
    () =>
      (cams.data ?? []).map((c) => {
        const st = c.status && CAMERA_STATE[c.status] ? c.status : 'offline';
        const sh = shards[shardOf(c.id ?? '', shards.length)];
        return {
          id: c.id ?? '',
          name: c.name ?? '',
          tenant: look.tenantName(c.tenant_id),
          tenantId: c.tenant_id ?? '',
          site: sites.data?.find((s) => s.id === c.site_id)?.name ?? '',
          status: st,
          code: CAMERA_STATE[st]!.codes[0] ?? '',
          reason: c.status_reason ?? '',
          lastFrame: c.last_frame_at ?? '',
          shard: sh?.instance ?? '—',
          resolution: c.resolution ?? '',
        };
      }),
    [cams.data, sites.data, shards, look],
  );
  const counts = CAMERA_STATES.map((s) => ({ key: s, label: tk(s), color: STATE_COLOR[s]!, value: rows.filter((r) => r.status === s).length })).filter((x) => x.value > 0);
  const h = useMemo(() => gridColumnHelper<CamRow>(), []);
  const columns = useMemo(
    () => [
      h.accessor('name', { id: 'name', cell: (c) => <span className="grid min-w-40"><span className="font-medium">{c.getValue()}</span><span className="truncate text-xs text-faint">{c.row.original.site}</span></span> }),
      h.accessor('tenant', { id: 'tenant', filterFn: 'inSet', cell: (c) => <Link href={`/admin/tenants/${c.row.original.tenantId}?tab=health`} className="hover:underline">{c.getValue()}</Link> }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <CameraStateBadge status={c.getValue()} /> }),
      h.accessor('reason', { id: 'reason', cell: (c) => <span className="block max-w-xs truncate text-xs text-muted-foreground" title={c.getValue()}>{c.getValue() || '—'}</span> }),
      h.accessor('lastFrame', { id: 'lastFrame', sortFn: 'datetime', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="relative" className="whitespace-nowrap text-xs" /> : <span className="text-faint">—</span>) }),
      h.accessor('shard', { id: 'shard', filterFn: 'inSet', cell: (c) => <span className="whitespace-nowrap font-mono text-xs">{c.getValue()}</span> }),
      h.accessor('resolution', { id: 'resolution', cell: (c) => <span className="tabular text-xs">{c.getValue() || '—'}</span> }),
    ],
    [h],
  );
  const info: Record<string, GridColumnInfo<CamRow>> = {
    name: { label: t('cols.camera'), pinned: true },
    tenant: { label: t('cols.customer') },
    status: { label: t('cols.state'), csv: (r) => `${r.status}${r.code ? ` (${r.code})` : ''}` },
    reason: { label: t('cols.reason') },
    lastFrame: { label: t('cols.lastFrame') },
    shard: { label: t('cols.shard') },
    resolution: { label: t('cols.resolution') },
  };
  const tot = fleet.data?.totals;
  const tenantNames = [...new Set(rows.map((r) => r.tenant))].filter(Boolean).sort();
  return (
    <div data-testid="stream-fleet">
      <PageHeader title={t('title')} description={t('subtitle')} meta={<LiveStamp at={fleet.dataUpdatedAt || null} onRefresh={() => { void fleet.refetch(); void cams.refetch(); }} refreshing={fleet.isFetching} />} />
      <div className="mb-4 grid gap-4 xl:grid-cols-[1fr_2fr]">
        <PanelCard title={t('states')} description={t('statesHint')} query={cams}>
          <div className="flex flex-wrap items-center gap-5">
            <DonutChart label={t('states')} data={counts} centerValue={tot ? f.number((tot.online + tot.degraded) / Math.max(1, tot.cameras), { style: 'percent', maximumFractionDigits: 0 }) : '—'} centerLabel={t('streaming')} size={124} />
            <ChartLegend series={counts} className="grid gap-1" />
          </div>
        </PanelCard>
        <PanelCard title={t('shards')} query={fleet}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {shards.map((s) => (
              <div key={s.index} className="grid gap-1.5 rounded-lg border border-border p-3">
                <span className="flex items-center gap-2 font-mono text-xs"><StatusDot tone={s.status === 'ok' ? 'ok' : s.status === 'degraded' ? 'warning' : 'error'} />{s.instance}</span>
                <span className="tabular text-xl font-semibold">{s.cameras_online}<span className="text-sm font-normal text-muted-foreground">/{s.cameras}</span></span>
                <span className="text-xs text-muted-foreground">{t('online')}</span>
                {s.spool_bytes ? <Badge size="sm" tone="warning">{t('spooling', { size: bytes(s.spool_bytes) })}</Badge> : null}
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">{t('codes')}</p>
        </PanelCard>
      </div>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('cameras')}
          urlKey="sf"
          defaultSort="status"
          pageSize={25}
          csvName="watchman-stream-fleet"
          searchPlaceholder={t('search')}
          loading={cams.isPending}
          error={cams.error}
          onRetry={() => void cams.refetch()}
          emptyTitle={t('empty')}
          facets={[
            { columnId: 'status', label: t('cols.state'), options: CAMERA_STATES.map((s) => ({ value: s, label: tk(s) })) },
            { columnId: 'tenant', label: t('cols.customer'), options: tenantNames.map((n) => ({ value: n, label: n })) },
            { columnId: 'shard', label: t('cols.shard'), options: shards.map((s) => ({ value: s.instance, label: s.instance })) },
          ]}
        />
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// WhatsApp template health + notification delivery
// ---------------------------------------------------------------------------------------------------------------
const WA_STATUS_TONE = { approved: 'success', pending: 'info', rejected: 'danger', paused: 'warning', disabled: 'neutral' } as const;
const QUALITY_TONE = { high: 'success', medium: 'warning', low: 'danger', unknown: 'neutral' } as const;
const RATING_TONE = { GREEN: 'success', YELLOW: 'warning', RED: 'danger', UNKNOWN: 'neutral' } as const;

export function WhatsappView() {
  const t = useTranslations('waTemplates');
  const f = useFormatter();
  const q = useQuery({ queryKey: ['admin', 'whatsapp'], queryFn: () => get('/admin/whatsapp/templates'), refetchInterval: 60_000 });
  const del = useQuery({ queryKey: ['admin', 'alert-deliveries'], queryFn: () => listAll((cursor) => get('/alert-deliveries', { query: { limit: 200, ...(cursor ? { cursor } : {}) } }), 5) });
  const tpl = q.data?.templates ?? [];
  const sent = tpl.reduce((s, x) => s + x.sent_24h, 0);
  const failed = tpl.reduce((s, x) => s + x.failed_24h, 0);
  const channels = deliveryStats(del.data ?? []);
  const pct = (v: number | null | undefined) => (v == null ? '—' : f.number(v, { style: 'percent', maximumFractionDigits: 1 }));
  return (
    <div data-testid="whatsapp-health">
      <PageHeader title={t('title')} description={t('subtitle')} meta={<LiveStamp at={q.dataUpdatedAt || null} onRefresh={() => void q.refetch()} refreshing={q.isFetching} />} />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.sent')} icon={<Send />} loading={q.isPending} value={f.number(sent)} hint={t('stats.sentHint')} />
        <Stat label={t('stats.failed')} icon={<MessageCircle />} loading={q.isPending} value={pct(sent ? failed / sent : 0)} hint={t('stats.failedHint', { n: f.number(failed) })} />
        <Stat label={t('stats.attention')} loading={q.isPending} value={f.number(tpl.filter((x) => x.status !== 'approved').length)} hint={t('stats.attentionHint')} />
        <Stat label={t('stats.number')} icon={<Phone />} loading={q.isPending} value={q.data?.phone_numbers[0] ? `•••• ${q.data.phone_numbers[0].display_last4}` : '—'} hint={q.data?.phone_numbers[0] ? t('stats.numberHint', { rating: t(`rating.${q.data.phone_numbers[0].quality_rating}`), limit: q.data.phone_numbers[0].messaging_limit ?? '—' }) : ''} />
      </section>
      <div className="grid gap-4">
        <PanelCard title={t('templates')} description={t('templatesHint')} query={q} bodyClassName="p-0">
          <Table label={t('templates')}>
            <THead><TR><TH>{t('cols.name')}</TH><TH>{t('cols.status')}</TH><TH>{t('cols.quality')}</TH><TH className="text-end">{t('cols.sent')}</TH><TH className="text-end">{t('cols.delivered')}</TH><TH className="text-end">{t('cols.read')}</TH><TH>{t('cols.note')}</TH></TR></THead>
            <TBody>
              {tpl.map((x) => (
                <TR key={`${x.name}-${x.language}`}>
                  <TD><span className="font-mono text-[13px]">{x.name}</span><span className="block text-xs text-muted-foreground">{t(`lang.${x.language === 'ta' ? 'ta' : 'en'}`)} · {t(`category.${x.category}`)}</span></TD>
                  <TD><Badge size="sm" tone={WA_STATUS_TONE[x.status]}>{t(`status.${x.status}`)}</Badge></TD>
                  <TD><Badge size="sm" tone={QUALITY_TONE[x.quality]}>{t(`quality.${x.quality}`)}</Badge></TD>
                  <TD className="tabular text-end">{f.number(x.sent_24h)}</TD>
                  <TD className="tabular text-end">{pct(x.delivered_rate)}</TD>
                  <TD className="tabular text-end">{pct(x.read_rate)}</TD>
                  <TD className="max-w-xs text-xs text-muted-foreground">{x.last_rejection_reason ?? (x.updated_at ? <>{t('updated')} <Time value={x.updated_at} mode="relative" /></> : '—')}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </PanelCard>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <PanelCard title={t('numbers')} query={q} bodyClassName="p-0">
            <Table label={t('numbers')}>
              <THead><TR><TH>{t('cols.number')}</TH><TH>{t('cols.rating')}</TH><TH>{t('cols.limit')}</TH></TR></THead>
              <TBody>
                {(q.data?.phone_numbers ?? []).map((p) => (
                  <TR key={p.phone_number_id}>
                    <TD className="tabular">•••• {p.display_last4}</TD>
                    <TD><Badge size="sm" tone={RATING_TONE[p.quality_rating]}>{t(`rating.${p.quality_rating}`)}</Badge></TD>
                    <TD className="font-mono text-xs">{p.messaging_limit ?? '—'}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </PanelCard>
          <PanelCard title={t('delivery')} description={t('deliveryHint')} query={del} bodyClassName="p-0">
            {channels.length === 0 ? <EmptyState title={t('noDeliveries')} /> : (
              <Table label={t('delivery')}>
                <THead><TR><TH>{t('cols.channel')}</TH><TH className="text-end">{t('cols.total')}</TH><TH>{t('cols.success')}</TH><TH className="text-end">{t('cols.failed')}</TH></TR></THead>
                <TBody>
                  {channels.map((c) => (
                    <TR key={c.channel}>
                      <TD>{t.has(`channel.${c.channel}`) ? t(`channel.${c.channel}`) : c.channel}</TD>
                      <TD className="tabular text-end">{f.number(c.total)}</TD>
                      <TD className="min-w-32"><Meter value={c.total ? (c.delivered / c.total) * 100 : null} label={t('successFor', { channel: c.channel })} warnAt={101} dangerAt={101} /></TD>
                      <TD className="tabular text-end">{c.failed ? <Badge size="sm" tone="danger">{f.number(c.failed)}</Badge> : 0}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </PanelCard>
        </div>
      </div>
    </div>
  );
}


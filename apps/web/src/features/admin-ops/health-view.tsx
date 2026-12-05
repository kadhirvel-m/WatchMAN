'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { ArrowRight, Cable, Cpu, Database, HardDrive, Inbox, Network, Server, Workflow } from 'lucide-react';
import { api } from '@/lib/api/client';
import { Badge, StatusDot } from '@/components/ds/badge';
import { buttonVariants } from '@/components/ds/button';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { Time } from '@/components/common/time';
import { LiveStamp, NotInApi, PanelCard } from '@/features/admin-shared/components';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { backlogTone, utilTone } from './ops-data';

export const useHealth = () => useQuery({ queryKey: ['admin', 'health'], queryFn: api.admin.health, refetchInterval: 15_000 });
export const useCapacity = () => useQuery({ queryKey: ['admin', 'capacity'], queryFn: api.admin.capacity, refetchInterval: 30_000 });

/** GPU + queue capacity summary (the panel keeps the `capacity` test id). */
export function CapacitySummary() {
  const t = useTranslations('systemHealth');
  const c = useCapacity();
  const unavailable = (s: string) => (s === 'unavailable' ? t('capacityUnavailable') : t('capacityNoData'));
  return (
    <PanelCard title={t('capacityTitle')} icon={<Cpu />} query={c} actions={<Link href="/admin/capacity" className={buttonVariants({ variant: 'ghost', size: 'xs' })}>{t('details')}<ArrowRight aria-hidden className="rtl:rotate-180" /></Link>}>
      {c.data ? (
        <div className="grid gap-4" data-testid="capacity">
          {c.data.status === 'unavailable' ? <p role="status" className="rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning">{t('capacityDown', { reason: c.data.reason ?? '' })}</p> : null}
          <p className="text-sm">{c.data.dlq.status === 'ok' ? t('dlqDepth', { n: c.data.dlq.messages ?? 0 }) : unavailable(c.data.dlq.status)}</p>
          {c.data.gpus.status !== 'ok' ? (
            <p className="text-sm text-muted-foreground">{unavailable(c.data.gpus.status)}</p>
          ) : (
            <Table label={t('gpus')}>
              <THead><TR><TH>{t('gpu')}</TH><TH className="text-end">{t('gpuUtil')}</TH><TH className="text-end">{t('gpuMem')}</TH><TH className="text-end">{t('gpuTemp')}</TH></TR></THead>
              <TBody>
                {c.data.gpus.items.map((g) => (
                  <TR key={`${g.host}/${g.gpu}`}>
                    <TD><span className="font-mono text-xs">{g.host} #{g.gpu}</span>{g.model ? <span className="block text-xs text-muted-foreground">{g.model}</span> : null}</TD>
                    <TD className="tabular text-end"><Badge size="sm" tone={utilTone(g.util_percent)}>{g.util_percent == null ? '—' : `${g.util_percent}%`}</Badge></TD>
                    <TD className="tabular text-end">{g.mem_used_mib != null && g.mem_total_mib ? `${(g.mem_used_mib / 1024).toFixed(1)} / ${(g.mem_total_mib / 1024).toFixed(1)} GiB` : '—'}</TD>
                    <TD className="tabular text-end">{g.temp_c != null ? `${g.temp_c} °C` : '—'}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </div>
      ) : null}
    </PanelCard>
  );
}

export function HealthView() {
  const t = useTranslations('systemHealth');
  const tk = useTranslations('adminKit');
  const f = useFormatter();
  const q = useHealth();
  const c = useCapacity();
  const h = q.data;
  const services = Object.entries(h?.services ?? {});
  const down = services.filter(([, s]) => s.stale).length;
  const degraded = services.filter(([, s]) => !s.stale && s.status !== 'ok').length;
  const streams = Object.entries(h?.nats?.streams ?? {});
  const dlq = h?.nats?.streams?.WM_DLQ?.messages ?? 0;
  const backlog = c.data?.queues.status === 'ok' ? c.data.queues.items.reduce((s, x) => s + x.pending, 0) : null;
  const svcState = (s: { stale?: boolean; status?: string }) => (s.stale ? 'down' : s.status === 'ok' ? 'up' : 'degraded');
  return (
    <div data-testid="system-health">
      <PageHeader title={t('title')} description={t('subtitle')} meta={<LiveStamp at={q.dataUpdatedAt || null} onRefresh={() => { void q.refetch(); void c.refetch(); }} refreshing={q.isFetching} />} />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.services')} icon={<Server />} loading={q.isPending} value={`${services.length - down - degraded}/${services.length}`} hint={down || degraded ? t('stats.servicesBad', { down, degraded }) : t('stats.servicesOk')} />
        <Stat label={t('stats.db')} icon={<Database />} loading={q.isPending} value={h ? `${h.database.latency_ms ?? 0} ms` : '—'} hint={h?.database.status === 'ok' ? t('stats.dbOk') : t('stats.dbBad')} />
        <Stat label={t('stats.nats')} icon={<Workflow />} loading={q.isPending || c.isPending} value={backlog === null ? '—' : f.number(backlog)} hint={t('stats.natsHint', { n: streams.length })} />
        <Stat label={t('dlq')} icon={<Inbox />} loading={q.isPending} value={f.number(dlq)} hint={dlq ? t('dlqWaiting') : t('dlqEmpty')} />
      </section>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <PanelCard title={t('services')} icon={<Server />} query={q} bodyClassName="p-0">
          <Table label={t('services')}>
            <THead><TR><TH>{t('service')}</TH><TH>{t('state')}</TH><TH>{t('version')}</TH><TH>{t('instance')}</TH><TH>{t('lastSeen')}</TH></TR></THead>
            <TBody>
              {services.map(([name, s]) => {
                const st = svcState(s);
                return (
                  <TR key={name}>
                    <TD className="whitespace-nowrap font-mono text-[13px]">{name}</TD>
                    <TD><Badge size="sm" tone={st === 'up' ? 'success' : st === 'degraded' ? 'warning' : 'danger'} className="gap-1.5"><StatusDot tone={st === 'up' ? 'ok' : st === 'degraded' ? 'warning' : 'error'} />{t(`states.${st}`)}</Badge></TD>
                    <TD className="tabular text-xs">{s.version ?? '—'}</TD>
                    <TD className="whitespace-nowrap font-mono text-xs">{s.instance ?? '—'}</TD>
                    <TD>{s.at ? <Time value={s.at} mode="relative" className="whitespace-nowrap text-xs" /> : '—'}</TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </PanelCard>
        <PanelCard title={t('queues')} icon={<Workflow />} query={q} bodyClassName="p-0" actions={<Link href="/admin/dlq" className={buttonVariants({ variant: 'ghost', size: 'xs' })}>{t('dlq')}<ArrowRight aria-hidden className="rtl:rotate-180" /></Link>}>
          <div className="flex flex-wrap gap-2 px-4 pt-3 text-sm">
            <Badge tone={h?.database.status === 'ok' ? 'success' : 'danger'}>{h ? t('database', { status: h.database.status, ms: h.database.latency_ms ?? 0 }) : '—'}</Badge>
            <Badge tone={h?.nats?.connected ? 'success' : 'danger'}>{t('nats', { status: h?.nats?.status ?? (h?.nats?.connected ? 'ok' : 'down') })}</Badge>
          </div>
          <Table label={t('queues')}>
            <THead><TR><TH>{t('stream')}</TH><TH className="text-end">{t('messages')}</TH><TH className="text-end">{t('consumers')}</TH></TR></THead>
            <TBody>
              {streams.map(([name, x]) => (
                <TR key={name}>
                  <TD className="font-mono text-xs">{name}</TD>
                  <TD className="tabular text-end">{name === 'WM_DLQ' && (x.messages ?? 0) > 0 ? <Badge size="sm" tone="warning">{f.number(x.messages ?? 0)}</Badge> : f.number(x.messages ?? 0)}</TD>
                  <TD className="tabular text-end">{x.consumers ?? 0}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
          {c.data?.queues.status === 'ok' ? (
            <div className="border-t border-border px-4 py-3">
              <p className="mb-2 text-xs font-medium text-muted-foreground">{t('backlog')}</p>
              <ul className="grid gap-1.5">
                {c.data.queues.items.slice(0, 6).map((x) => (
                  <li key={`${x.stream}/${x.consumer}`} className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-mono">{x.consumer}</span>
                    <Badge size="sm" tone={backlogTone(x.pending)}>{f.number(x.pending)}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </PanelCard>
        <CapacitySummary />
        <PanelCard title={t('edge')} description={t('edgeHint')} icon={<Network />}>
          <ul className="grid grid-cols-1 gap-3">
            {(['storage', 'tunnel', 'watchdog'] as const).map((k) => {
              const Icon = k === 'storage' ? HardDrive : k === 'tunnel' ? Cable : Network;
              return (
                <li key={k} className="flex flex-wrap items-start gap-3 rounded-lg border border-border p-3">
                  <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="grid min-w-0 flex-1 gap-1">
                    <span className="text-sm font-medium">{t(`edgeItems.${k}`)}</span>
                    <span className="text-xs text-muted-foreground">{t(`edgeHints.${k}`)}</span>
                  </div>
                  <Badge size="sm" tone="outline">{tk('notInApi')}</Badge>
                </li>
              );
            })}
          </ul>
          <NotInApi className="mt-3">{t('edgeMissing')}</NotInApi>
        </PanelCard>
      </div>
    </div>
  );
}

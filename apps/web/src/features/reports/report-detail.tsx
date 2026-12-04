'use client';
/**
 * /reports/[kind] — jewellery | logistics | claims | digest. Charts + tables for a range (≤ 93 days), CSV export and a
 * print layout (the shell hides itself under `print:`). A kind that does not fit the tenant's vertical is "not found".
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Download, FileQuestion, Printer } from 'lucide-react';
import { api } from '@/lib/api/client';
import { downloadCsv } from '@/lib/csv';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DonutChart, ChartLegend, StackedBarChart } from '@/components/ds/charts';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState } from '@/components/ds/states';
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '@/components/ds/table';
import { useFmt } from '@/features/monitor-shared/format';
import { RangeControls, useRangeWindow, type RangeWindow } from '@/features/monitor-shared/range';
import { BackLink, ListSkeleton, MonError, Section, StatGrid, useRuleNames, useVertical } from '@/features/monitor-shared/ui';
import { localized } from '@/lib/utils';

export const REPORT_KINDS = ['jewellery', 'logistics', 'claims', 'digest'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
/** Which kinds a vertical may open. */
export const kindAllowed = (kind: string, vertical: 'jewellery' | 'logistics'): kind is ReportKind => (REPORT_KINDS as readonly string[]).includes(kind) && (kind === 'claims' || kind === 'digest' || kind === vertical);
const STATUS_COLORS: Record<string, string> = { new: 'var(--chart-high)', acknowledged: 'var(--chart-1)', resolved: 'var(--success)', false_alarm: 'var(--chart-info)', escalated: 'var(--chart-critical)' };

export function ReportDetail({ kind }: { kind: string }) {
  const t = useTranslations('monitorReports');
  const vertical = useVertical();
  const w = useRangeWindow('30d', ['7d', '30d', '90d']);
  if (!kindAllowed(kind, vertical)) {
    return (
      <>
        <BackLink href="/reports" label={t('back')} />
        <h1 className="sr-only">{t('notFound')}</h1>
        <Card><EmptyState icon={<FileQuestion />} title={t('notFound')} description={t('notFoundHint')} action={<Link href="/reports" className="text-sm font-medium text-primary hover:underline">{t('back')}</Link>} /></Card>
      </>
    );
  }
  return (
    <>
      <div className="print:hidden"><BackLink href="/reports" label={t('back')} /></div>
      <PageHeader
        title={t(`cards.${kind}.title`)}
        description={t(`cards.${kind}.hint`)}
        actions={
          <Button variant="outline" size="sm" onClick={() => window.print()} className="print:hidden">
            <Printer aria-hidden />
            {t('print')}
          </Button>
        }
      />
      {kind !== 'digest' ? <Card className="mb-4 p-3 print:hidden"><RangeControls w={w} allowed={['7d', '30d', '90d']} /></Card> : null}
      {kind === 'claims' ? <Claims w={w} /> : kind === 'digest' ? <Digest /> : <Vertical w={w} kind={kind} />}
    </>
  );
}

function Vertical({ w, kind }: { w: RangeWindow; kind: 'jewellery' | 'logistics' }) {
  const t = useTranslations('monitorReports');
  const fmt = useFmt();
  const rule = useRuleNames();
  const q = { from: w.from, to: w.to, ...(w.site ? { site_id: w.site } : {}) };
  const r = useQuery({ queryKey: ['reports', kind, q], queryFn: () => (kind === 'jewellery' ? api.jewelleryReport(q) : api.logisticsReport(q)) });
  const rules = useMemo(() => [...(r.data?.events.by_rule ?? [])].sort((a, b) => b.events - a.events), [r.data]);
  if (r.error && !r.data) return <Card><MonError error={r.error} onRetry={() => void r.refetch()} /></Card>;
  const d = r.data;
  const status = Object.entries(d?.alerts.by_status ?? {}).map(([k, v]) => ({ key: k, label: t.has(`alertStatus.${k}`) ? t(`alertStatus.${k}`) : k, value: v, color: STATUS_COLORS[k] ?? 'var(--chart-axis)' }));
  const csv = () => downloadCsv(`${kind}-report-${w.from.slice(0, 10)}.csv`, [[t('cols.rule'), t('cols.events')], ...rules.map((x) => [rule(x.rule_id), x.events])]);
  return (
    <>
      <StatGrid label={t('summary')}>
        <Stat label={t('alertsRaised')} value={fmt.num(d?.alerts.raised ?? 0)} loading={r.isPending} />
        <Stat label={t('falseAlarmRate')} value={fmt.pct(d?.alerts.false_alarm_rate)} loading={r.isPending} />
        <Stat label={t('confirmedIncidents')} value={fmt.num(d?.events.confirmed_incidents ?? 0)} loading={r.isPending} />
        {kind === 'jewellery' ? (
          <Stat label={t('footfall')} value={fmt.num(d?.footfall ?? 0)} loading={r.isPending} />
        ) : (
          <Stat label={t('gateVisits')} value={fmt.num(d?.gate?.visits ?? 0)} loading={r.isPending} hint={d?.gate ? t('detention', { count: d.gate.detention_exceeded ?? 0 }) : undefined} />
        )}
      </StatGrid>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Section
          title={t('eventsByRule')}
          actions={<Button size="sm" variant="ghost" onClick={csv} disabled={!rules.length} className="print:hidden"><Download aria-hidden />CSV</Button>}
        >
          {r.isPending ? <ListSkeleton rows={4} header={false} /> : !rules.length ? <EmptyState compact title={t('noEvents')} /> : (
            <>
              <StackedBarChart data={rules.slice(0, 8).map((x) => ({ label: rule(x.rule_id), events: x.events }))} series={[{ key: 'events', label: t('cols.events'), color: 'var(--chart-1)' }]} label={t('eventsByRule')} height={220} />
              <TableScroll className="mt-3">
                <Table>
                  <THead><Tr><Th>{t('cols.rule')}</Th><Th className="text-end">{t('cols.events')}</Th></Tr></THead>
                  <TBody>
                    {rules.map((x) => <Tr key={x.rule_id}><Td>{rule(x.rule_id)}</Td><Td className="text-end tabular-nums">{fmt.num(x.events)}</Td></Tr>)}
                  </TBody>
                </Table>
              </TableScroll>
            </>
          )}
        </Section>
        <div className="grid content-start gap-4">
          <Section title={t('alertsByStatus')}>
            {r.isPending ? <ListSkeleton rows={2} header={false} /> : (
              <div className="flex flex-wrap items-center gap-4">
                <DonutChart data={status} label={t('alertsByStatus')} centerValue={fmt.num(d?.alerts.raised ?? 0)} centerLabel={t('alertsRaised')} emptyText={t('noEvents')} />
                <ChartLegend series={status.map((s) => ({ key: s.key, label: s.label, color: s.color, value: s.value }))} />
              </div>
            )}
          </Section>
          {kind === 'logistics' && d?.gate ? (
            <Section title={t('gate')}>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-xs text-muted-foreground">{t('uniquePlates')}</dt><dd className="font-semibold tabular-nums">{fmt.num(d.gate.unique_plates ?? 0)}</dd></div>
                <div><dt className="text-xs text-muted-foreground">{t('unknownVehicles')}</dt><dd className="font-semibold tabular-nums">{fmt.num(d.gate.unknown_vehicles ?? 0)}</dd></div>
                <div><dt className="text-xs text-muted-foreground">{t('dwellP50')}</dt><dd className="font-semibold tabular-nums">{fmt.duration(d.gate.dwell_p50_s)}</dd></div>
                <div><dt className="text-xs text-muted-foreground">{t('dwellP90')}</dt><dd className="font-semibold tabular-nums">{fmt.duration(d.gate.dwell_p90_s)}</dd></div>
              </dl>
            </Section>
          ) : null}
        </div>
      </div>
    </>
  );
}

function Claims({ w }: { w: RangeWindow }) {
  const t = useTranslations('monitorReports');
  const fmt = useFmt();
  const q = { from: w.from, to: w.to, ...(w.site ? { site_id: w.site } : {}) };
  const r = useQuery({ queryKey: ['reports', 'claims', q], queryFn: () => api.claimsReport(q) });
  if (r.error && !r.data) return <Card><MonError error={r.error} onRetry={() => void r.refetch()} /></Card>;
  const d = r.data;
  const csv = () => downloadCsv(`claims-${w.from.slice(0, 10)}.csv`, [[t('cols.incident'), t('cols.started'), t('cols.priority'), t('cols.status')], ...(d?.incidents ?? []).map((i) => [i.title ?? '', i.started_at ?? '', i.priority ?? '', i.status ?? ''])]);
  return (
    <>
      <StatGrid label={t('summary')}>
        <Stat label={t('incidents')} value={d?.incidents.length ?? 0} loading={r.isPending} />
        <Stat label={t('packs')} value={d?.evidence_packs.length ?? 0} loading={r.isPending} />
        <Stat label={t('sealed')} value={(d?.evidence_packs ?? []).filter((p) => p.sealed_at).length} loading={r.isPending} />
        <Stat label={t('acknowledged')} value={d?.acknowledged_alerts ?? 0} loading={r.isPending} />
      </StatGrid>
      <Section title={t('incidents')} actions={<Button size="sm" variant="ghost" onClick={csv} className="print:hidden"><Download aria-hidden />CSV</Button>} className="mb-4">
        {r.isPending ? <ListSkeleton rows={3} header={false} /> : !d?.incidents.length ? <EmptyState compact title={t('noIncidents')} /> : (
          <TableScroll>
            <Table>
              <THead><Tr><Th>{t('cols.incident')}</Th><Th>{t('cols.started')}</Th><Th>{t('cols.priority')}</Th><Th>{t('cols.status')}</Th></Tr></THead>
              <TBody>
                {d.incidents.map((i) => (
                  <Tr key={i.id}>
                    <Td><Link href={`/incidents/${i.id}`} className="font-medium hover:underline">{i.title}</Link></Td>
                    <Td className="tabular-nums">{fmt.dateTime(i.started_at)}</Td>
                    <Td>{i.priority ? <SeverityBadge severity={i.priority} size="sm" /> : null}</Td>
                    <Td>{i.status}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableScroll>
        )}
      </Section>
      <Section title={t('packs')}>
        {r.isPending ? <ListSkeleton rows={2} header={false} /> : !d?.evidence_packs.length ? <EmptyState compact title={t('noPacks')} /> : (
          <ul className="grid gap-2">
            {d.evidence_packs.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2 text-sm">
                <Link href={`/evidence/${p.id}`} className="font-medium hover:underline">{p.title ?? p.case_ref ?? p.id}</Link>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  {p.sealed_at ? <Badge size="sm" tone="success">{t('sealedOn', { date: fmt.date(p.sealed_at) })}</Badge> : <Badge size="sm" tone="neutral">{p.status}</Badge>}
                  <span className="font-mono">{(p.manifest_sha256 ?? '').slice(0, 12)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function Digest() {
  const t = useTranslations('monitorReports');
  const fmt = useFmt();
  const locale = useLocale();
  const rule = useRuleNames();
  const q = useQuery({ queryKey: ['summary', 'week'], queryFn: () => api.dailySummary({ period: 'week' }) });
  if (q.error && !q.data) return <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const s = q.data;
  const sev = Object.entries(s?.alerts?.by_severity ?? {}).map(([k, v]) => ({ label: k, value: v }));
  return (
    <div className="grid gap-4">
      <Section title={t('weekOf', { from: fmt.date(s?.from), to: fmt.date(s?.to) })}>
        {s ? <p className="text-base leading-relaxed" data-testid="digest-text">{localized(s.text, locale)}</p> : <ListSkeleton rows={2} header={false} />}
      </Section>
      <StatGrid label={t('summary')}>
        <Stat label={t('alertsTotal')} value={fmt.num(s?.stats.alerts_total ?? 0)} loading={q.isPending} />
        <Stat label={t('ackTypical')} value={fmt.duration(s?.alerts?.median_ack_seconds)} loading={q.isPending} />
        <Stat label={t('footfall')} value={fmt.num(s?.footfall?.in ?? 0)} loading={q.isPending} />
        <Stat label={t('uptime')} value={fmt.pct(s?.uptime?.average_percent === undefined ? null : s.uptime.average_percent / 100, 1)} loading={q.isPending} />
      </StatGrid>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={t('bySeverity')}>
          <StackedBarChart data={sev.map((x) => ({ label: x.label, n: x.value }))} series={[{ key: 'n', label: t('alertsTotal'), color: 'var(--chart-high)' }]} label={t('bySeverity')} height={180} loading={q.isPending} emptyText={t('noEvents')} />
        </Section>
        <Section title={t('topRules')}>
          <ul className="grid gap-1.5 text-sm">
            {Object.entries(s?.alerts?.by_rule ?? {}).sort(([, a], [, b]) => b - a).slice(0, 6).map(([k, v]) => (
              <li key={k} className="flex justify-between gap-2"><span className="truncate">{rule(k)}</span><span className="tabular-nums">{fmt.num(v)}</span></li>
            ))}
          </ul>
        </Section>
      </div>
    </div>
  );
}

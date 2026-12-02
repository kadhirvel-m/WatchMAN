'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Download } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { VerticalReport } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Stat, BarSpark } from '@/components/common/stat';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Time } from '@/components/common/time';
import { SeverityBadge } from '@/components/common/badges';
import { useMe } from '@/components/common/me-context';
import { downloadCsv } from '@/lib/csv';
import { localized } from '@/lib/utils';

const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Report range as RFC3339 (whole days, IST shown in UI; the gateway caps ranges at 93 days). */
const range = (from: string, to: string) => ({ from: new Date(`${from}T00:00:00+05:30`).toISOString(), to: new Date(`${to}T23:59:59+05:30`).toISOString() });
const tooLong = (from: string, to: string) => Date.parse(to) - Date.parse(from) > 92 * 86_400_000;

function Summary() {
  const t = useTranslations('reports');
  const f = useFormatter();
  const locale = useLocale();
  const [period, setPeriod] = useState<'day' | 'week' | 'month'>('day');
  const q = useQuery({ queryKey: ['summary', period], queryFn: () => api.dailySummary({ period }) });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('summary')}</CardTitle>
        <Select aria-label={t('period')} value={period} onChange={(e) => setPeriod(e.target.value as typeof period)} className="w-36">
          {(['day', 'week', 'month'] as const).map((p) => <option key={p} value={p}>{t(`periods.${p}`)}</option>)}
        </Select>
      </CardHeader>
      <CardContent>
        <QueryView query={q} rows={3}>
          {(s) => (
            <div className="grid gap-4">
              <p className="text-sm" data-testid="summary-text">{localized(s.text, locale)}</p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label={t('alertsTotal')} value={s.stats.alerts_total} hint={t('criticalCount', { count: s.stats.critical })} />
                <Stat label={t('acknowledged')} value={s.stats.acknowledged} />
                <Stat label={t('falseAlarms')} value={s.stats.false_alarms} />
                <Stat label={t('uptime')} value={s.stats.camera_uptime_pct === null || s.stats.camera_uptime_pct === undefined ? '—' : f.number(s.stats.camera_uptime_pct / 100, { style: 'percent', maximumFractionDigits: 1 })} />
              </div>
              {s.highlights.length ? (
                <ul className="grid gap-1 text-sm">
                  {s.highlights.map((h) => (
                    <li key={h.alert_id} className="flex flex-wrap items-center gap-2">
                      <SeverityBadge severity={h.severity} />
                      <a href={`/alerts/${h.alert_id}`} className="hover:underline">{localized(h.title, locale)}</a>
                      <Time value={h.at} mode="relative" className="text-xs text-muted-foreground" />
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </QueryView>
      </CardContent>
    </Card>
  );
}

function RuleTable({ r, file }: { r: VerticalReport; file: string }) {
  const t = useTranslations('reports');
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('eventsByRule')}</CardTitle>
        <Button size="sm" variant="outline" onClick={() => downloadCsv(file, [[t('rule'), t('events')], ...r.events.by_rule.map((x) => [x.rule_id, x.events])])}>
          <Download aria-hidden /> {t('csv')}
        </Button>
      </CardHeader>
      <CardContent>
        {r.events.by_rule.length === 0 ? <EmptyState title={t('noEvents')} /> : (
          <>
            <BarSpark label={t('eventsByRule')} data={r.events.by_rule.map((x) => ({ label: x.rule_id, value: x.events }))} />
            <Table label={t('eventsByRule')}>
              <THead><TR><TH>{t('rule')}</TH><TH className="text-end">{t('events')}</TH></TR></THead>
              <TBody>
                {r.events.by_rule.map((x) => <TR key={x.rule_id}><TD className="font-mono text-xs">{x.rule_id}</TD><TD className="tabular text-end">{x.events}</TD></TR>)}
              </TBody>
            </Table>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function AlertStats({ r }: { r: VerticalReport }) {
  const t = useTranslations('reports');
  const f = useFormatter();
  return (
    <>
      <Stat label={t('alertsRaised')} value={r.alerts.raised} />
      <Stat label={t('falseAlarmRate')} value={r.alerts.false_alarm_rate === null || r.alerts.false_alarm_rate === undefined ? '—' : f.number(r.alerts.false_alarm_rate, { style: 'percent', maximumFractionDigits: 0 })} />
      <Stat label={t('confirmedIncidents')} value={r.events.confirmed_incidents ?? 0} />
    </>
  );
}

function Jewellery({ from, to }: { from: string; to: string }) {
  const t = useTranslations('reports');
  const f = useFormatter();
  const q = useQuery({ queryKey: ['reports', 'jewellery', from, to], queryFn: () => api.jewelleryReport(range(from, to)) });
  return (
    <QueryView query={q} rows={6}>
      {(r) => (
        <div className="grid gap-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label={t('footfall')} value={r.footfall === undefined ? '—' : f.number(r.footfall)} />
            <AlertStats r={r} />
          </div>
          <RuleTable r={r} file={`jewellery-${from}-${to}.csv`} />
        </div>
      )}
    </QueryView>
  );
}

function Logistics({ from, to }: { from: string; to: string }) {
  const t = useTranslations('reports');
  const q = useQuery({ queryKey: ['reports', 'logistics', from, to], queryFn: () => api.logisticsReport(range(from, to)) });
  const visits = useQuery({ queryKey: ['vehicles-seen', 'report', from, to], queryFn: () => api.vehiclesSeen({ ...range(from, to), limit: 200 }), select: (p) => p.items });
  const hours = (s: number | null | undefined) => (s === null || s === undefined ? '—' : (s / 3600).toFixed(1));
  return (
    <QueryView query={q} rows={6}>
      {(r) => (
        <div className="grid gap-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label={t('visits')} value={r.gate?.visits ?? 0} hint={t('uniquePlates', { count: r.gate?.unique_plates ?? 0 })} />
            <Stat label={t('unknownTrucks')} value={r.gate?.unknown_vehicles ?? 0} tone={(r.gate?.unknown_vehicles ?? 0) > 0 ? 'warn' : 'good'} />
            <Stat label={t('detention')} value={r.gate?.detention_exceeded ?? 0} hint={t('limitHours', { h: hours(r.gate?.detention_limit_s) })} />
            <Stat label={t('dwellP50')} value={hours(r.gate?.dwell_p50_s)} hint={t('dwellP90', { h: hours(r.gate?.dwell_p90_s) })} />
          </div>
          <Card>
            <CardHeader>
              <CardTitle>{t('gateLog')}</CardTitle>
              <Button size="sm" variant="outline" onClick={() => downloadCsv(`gate-log-${from}-${to}.csv`, [[t('plate'), t('entry'), t('exit'), t('expected')], ...(visits.data ?? []).map((g) => [g.plate, g.entry_at, g.exit_at, g.expected])])}>
                <Download aria-hidden /> {t('csv')}
              </Button>
            </CardHeader>
            <CardContent>
              <Table label={t('gateLog')}>
                <THead><TR><TH>{t('plate')}</TH><TH>{t('entry')}</TH><TH>{t('exit')}</TH><TH>{t('expected')}</TH></TR></THead>
                <TBody>
                  {(visits.data ?? []).map((g) => (
                    <TR key={g.id}>
                      <TD className="font-mono">{g.plate}</TD>
                      <TD><Time value={g.entry_at ?? null} /></TD>
                      <TD>{g.exit_at ? <Time value={g.exit_at} /> : <Badge tone="warning">{t('onSite')}</Badge>}</TD>
                      <TD>{g.expected === false ? <Badge tone="danger">{t('unknownTruck')}</Badge> : t('yes')}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
          <div className="grid gap-3 sm:grid-cols-3"><AlertStats r={r} /></div>
          <RuleTable r={r} file={`logistics-${from}-${to}.csv`} />
        </div>
      )}
    </QueryView>
  );
}

function Claims({ from, to }: { from: string; to: string }) {
  const t = useTranslations('reports');
  const q = useQuery({ queryKey: ['reports', 'claims', from, to], queryFn: () => api.claimsReport(range(from, to)) });
  return (
    <QueryView query={q} rows={4}>
      {(r) => (
        <div className="grid gap-5">
          <Table label={t('evidencePacks')}>
            <THead><TR><TH>{t('packTitle')}</TH><TH>{t('caseRef')}</TH><TH>{t('sealed')}</TH><TH>{t('manifest')}</TH></TR></THead>
            <TBody>
              {r.evidence_packs.length === 0 ? <TR><TD colSpan={4} className="text-muted-foreground">{t('noPacks')}</TD></TR> : r.evidence_packs.map((p) => (
                <TR key={p.id}>
                  <TD>{p.title}</TD>
                  <TD>{p.case_ref ?? '—'}</TD>
                  <TD>{p.sealed_at ? <Time value={p.sealed_at} /> : '—'}</TD>
                  <TD className="font-mono text-xs break-all">{p.manifest_sha256?.slice(0, 16) ?? '—'}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
          <Table label={t('incidents')}>
            <THead><TR><TH>{t('packTitle')}</TH><TH>{t('status')}</TH><TH>{t('started')}</TH></TR></THead>
            <TBody>
              {r.incidents.length === 0 ? <TR><TD colSpan={3} className="text-muted-foreground">{t('noIncidents')}</TD></TR> : r.incidents.map((i) => (
                <TR key={i.id}><TD>{i.title}</TD><TD>{i.status}</TD><TD>{i.started_at ? <Time value={i.started_at} /> : '—'}</TD></TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </QueryView>
  );
}

export function ReportsView() {
  const t = useTranslations('reports');
  const tv = useTranslations('validation');
  const { activeTenant } = useMe();
  const [from, setFrom] = useState(() => iso(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(() => iso(new Date()));
  const vertical = activeTenant?.vertical === 'logistics' ? 'logistics' : 'jewellery';
  const invalid = tooLong(from, to) || from > to;
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('from')}><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label={t('to')} error={invalid ? tv('reportRange') : undefined}><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        }
      />
      <div className="mb-5"><Summary /></div>
      {invalid ? null : (
        <Tabs defaultValue={vertical}>
          <TabsList>
            <TabsTrigger value="jewellery">{t('jewellery')}</TabsTrigger>
            <TabsTrigger value="logistics">{t('logistics')}</TabsTrigger>
            <TabsTrigger value="claims">{t('claims')}</TabsTrigger>
          </TabsList>
          <TabsContent value="jewellery"><Jewellery from={from} to={to} /></TabsContent>
          <TabsContent value="logistics"><Logistics from={from} to={to} /></TabsContent>
          <TabsContent value="claims"><Claims from={from} to={to} /></TabsContent>
        </Tabs>
      )}
    </>
  );
}

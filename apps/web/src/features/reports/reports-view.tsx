'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { Download, Search } from 'lucide-react';
import { api, resourceUrl } from '@/lib/api/client';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, ErrorState, LoadingState } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Stat, BarSpark } from '@/components/common/stat';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { downloadCsv } from '@/lib/csv';

const iso = (d: Date) => d.toISOString().slice(0, 10);

function Jewellery({ from, to }: { from: string; to: string }) {
  const t = useTranslations('reports');
  const f = useFormatter();
  const q = useQuery({ queryKey: ['reports', 'jewellery', from, to], queryFn: () => api.jewelleryReport({ from, to }) });
  return (
    <QueryView query={q} rows={6}>
      {(r) => {
        const totalIn = r.footfall.reduce((s, d) => s + d.in, 0);
        return (
          <div className="grid gap-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label={t('footfall')} value={f.number(totalIn)} />
              <Stat label={t('conversion')} value={r.conversion_pct === null ? '—' : `${r.conversion_pct}%`} hint={t('conversionHint')} />
              <Stat label={t('staffTracked')} value={r.staff.length} />
            </div>
            <Card>
              <CardHeader>
                <CardTitle>{t('footfallByDay')}</CardTitle>
                <Button size="sm" variant="outline" onClick={() => downloadCsv(`footfall-${from}-${to}.csv`, [[t('day'), t('in'), t('out')], ...r.footfall.map((d) => [d.day, d.in, d.out])])}>
                  <Download aria-hidden /> {t('csv')}
                </Button>
              </CardHeader>
              <CardContent>
                <BarSpark label={t('footfallByDay')} data={r.footfall.map((d) => ({ label: d.day, value: d.in }))} />
              </CardContent>
            </Card>
            <div className="grid gap-5 lg:grid-cols-2">
              <Table label={t('conversionByCounter')}>
                <THead><TR><TH>{t('counter')}</TH><TH className="text-end">{t('sessions')}</TH><TH className="text-end">{t('bills')}</TH><TH className="text-end">{t('conversion')}</TH></TR></THead>
                <TBody>
                  {r.conversion_by_counter.map((c) => (
                    <TR key={c.counter}><TD>{c.counter}</TD><TD className="tabular text-end">{c.sessions}</TD><TD className="tabular text-end">{c.bills}</TD><TD className="tabular text-end">{c.sessions ? Math.round((c.bills / c.sessions) * 100) : 0}%</TD></TR>
                  ))}
                </TBody>
              </Table>
              <Table label={t('staff')}>
                <THead><TR><TH>{t('name')}</TH><TH className="text-end">{t('counterHours')}</TH><TH className="text-end">{t('phoneUse')}</TH></TR></THead>
                <TBody>
                  {r.staff.map((s) => (
                    <TR key={s.name}><TD>{s.name}</TD><TD className="tabular text-end">{(s.counter_minutes / 60).toFixed(1)}</TD><TD className="tabular text-end">{s.phone_use_events}</TD></TR>
                  ))}
                </TBody>
              </Table>
            </div>
            <Table label={t('attendance')}>
              <THead><TR><TH>{t('name')}</TH><TH>{t('date')}</TH><TH>{t('in')}</TH><TH>{t('out')}</TH><TH>{t('source')}</TH></TR></THead>
              <TBody>
                {r.attendance.map((a, i) => (
                  <TR key={i}><TD>{a.name}</TD><TD className="tabular">{a.date}</TD><TD className="tabular">{a.in_at ?? '—'}</TD><TD className="tabular">{a.out_at ?? '—'}</TD><TD><Badge tone={a.source === 'face' ? 'primary' : 'neutral'}>{t(`sources.${a.source}`)}</Badge></TD></TR>
                ))}
              </TBody>
            </Table>
          </div>
        );
      }}
    </QueryView>
  );
}

function Claims() {
  const t = useTranslations('reports');
  const [waybill, setWaybill] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [err, setErr] = useState<string>();
  const q = useQuery({ queryKey: ['claims', submitted], queryFn: () => api.claimEvidence(submitted), enabled: Boolean(submitted) });
  return (
    <Card>
      <CardHeader><CardTitle>{t('claims')}</CardTitle></CardHeader>
      <CardContent className="grid gap-4">
        <form
          role="search"
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!/^[A-Za-z0-9-]{4,32}$/.test(waybill.trim())) return setErr(t('waybillInvalid'));
            setErr(undefined);
            setSubmitted(waybill.trim());
          }}
        >
          <Field label={t('waybill')} error={err} className="min-w-56 flex-1">
            <Input value={waybill} onChange={(e) => setWaybill(e.target.value)} placeholder="LR-2026-1001" />
          </Field>
          <Button type="submit"><Search aria-hidden /> {t('find')}</Button>
        </form>
        {submitted ? (
          q.isPending ? <LoadingState rows={2} /> : q.error ? <ErrorState error={q.error} /> : q.data && q.data.scans.length ? (
            <ul className="grid gap-2">
              {q.data.scans.map((s, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
                  <Time value={s.at} />
                  <span className="font-medium">{s.location}</span>
                  <span className="text-muted-foreground">{s.camera_name}</span>
                  {s.clip_path && resourceUrl(s.clip_path) ? (
                    <a className="ms-auto text-primary underline" href={resourceUrl(s.clip_path)!} rel="noopener">{t('clip')}</a>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : <EmptyState title={t('noScans')} />
        ) : null}
      </CardContent>
    </Card>
  );
}

function Logistics({ from, to }: { from: string; to: string }) {
  const t = useTranslations('reports');
  const q = useQuery({ queryKey: ['reports', 'logistics', from, to], queryFn: () => api.logisticsReport({ from, to }) });
  return (
    <div className="grid gap-5">
      <QueryView query={q} rows={5}>
        {(r) => (
          <>
            <Card>
              <CardHeader>
                <CardTitle>{t('gateLog')}</CardTitle>
                <Button size="sm" variant="outline" onClick={() => downloadCsv(`gate-log-${from}-${to}.csv`, [[t('plate'), t('entry'), t('exit'), t('expected'), t('ewayBill')], ...r.gate_log.map((g) => [g.plate, g.entry_at, g.exit_at, g.expected, g.eway_bill])])}>
                  <Download aria-hidden /> {t('csv')}
                </Button>
              </CardHeader>
              <CardContent>
                <Table label={t('gateLog')}>
                  <THead><TR><TH>{t('plate')}</TH><TH>{t('entry')}</TH><TH>{t('exit')}</TH><TH>{t('expected')}</TH><TH>{t('ewayBill')}</TH></TR></THead>
                  <TBody>
                    {r.gate_log.map((g) => (
                      <TR key={g.plate + g.entry_at}>
                        <TD className="font-mono">{g.plate}</TD>
                        <TD><Time value={g.entry_at} /></TD>
                        <TD>{g.exit_at ? <Time value={g.exit_at} /> : <Badge tone="info">{t('onSite')}</Badge>}</TD>
                        <TD>{g.expected ? <Badge tone="success">{t('yes')}</Badge> : <Badge tone="danger">{t('unknownTruck')}</Badge>}</TD>
                        <TD className="tabular">{g.eway_bill ?? '—'}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </CardContent>
            </Card>
            <div className="grid gap-5 lg:grid-cols-2">
              <Table label={t('detention')}>
                <THead><TR><TH>{t('plate')}</TH><TH className="text-end">{t('hoursOnSite')}</TH><TH className="text-end">{t('limit')}</TH></TR></THead>
                <TBody>
                  {r.detention.map((d) => (
                    <TR key={d.plate}><TD className="font-mono">{d.plate}</TD><TD className="tabular text-end text-destructive">{d.hours.toFixed(1)}</TD><TD className="tabular text-end">{d.threshold_h}</TD></TR>
                  ))}
                </TBody>
              </Table>
              <Table label={t('dockTurnaround')}>
                <THead><TR><TH>{t('dock')}</TH><TH className="text-end">{t('trucks')}</TH><TH className="text-end">{t('avgMin')}</TH><TH className="text-end">{t('idleMin')}</TH></TR></THead>
                <TBody>
                  {r.dock_turnaround.map((d) => (
                    <TR key={d.dock}><TD>{d.dock}</TD><TD className="tabular text-end">{d.trucks}</TD><TD className="tabular text-end">{d.avg_min}</TD><TD className="tabular text-end">{d.idle_min}</TD></TR>
                  ))}
                </TBody>
              </Table>
            </div>
          </>
        )}
      </QueryView>
      <Claims />
    </div>
  );
}

export function ReportsView() {
  const t = useTranslations('reports');
  const { activeTenant } = useMe();
  const [from, setFrom] = useState(() => iso(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(() => iso(new Date()));
  const vertical = activeTenant?.vertical ?? 'jewellery';
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('from')}><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label={t('to')}><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        }
      />
      <Tabs defaultValue={vertical}>
        <TabsList>
          <TabsTrigger value="jewellery">{t('jewellery')}</TabsTrigger>
          <TabsTrigger value="logistics">{t('logistics')}</TabsTrigger>
        </TabsList>
        <TabsContent value="jewellery"><Jewellery from={from} to={to} /></TabsContent>
        <TabsContent value="logistics"><Logistics from={from} to={to} /></TabsContent>
      </Tabs>
    </>
  );
}

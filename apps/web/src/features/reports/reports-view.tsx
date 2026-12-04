'use client';
/**
 * /reports — the reports hub: today's / this week's plain-language summary, answer-time and camera-uptime trends,
 * the vertical's detailed reports (jewellery or logistics, insurance claims, digest), and generated PDF reports
 * (daily / weekly / monthly) with signed downloads. Ranges are capped at 93 days by the gateway.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { BadgeCheck, Building2, ChevronRight, Download, FileBarChart, FileText, Footprints, Loader2, Plus, Scale, ShieldCheck, Timer, Video } from 'lucide-react';
import { api, get, post } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import { useMe } from '@/components/common/me-context';
import { openSignedUrl } from '@/components/common/document-button';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { AreaTrendChart } from '@/components/ds/charts';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '@/components/ds/table';
import { toast } from '@/components/ds/toast';
import { useGeneratedReports, type GeneratedReport } from '@/features/monitor-shared/api';
import { DAY, istDay, istMidnight, useFmt } from '@/features/monitor-shared/format';
import { ListSkeleton, MonError, Section, StatGrid, noteWriteError, useVertical } from '@/features/monitor-shared/ui';
import { localized } from '@/lib/utils';

const PERIODS = ['day', 'week', 'month'] as const;
const GEN_KINDS = ['daily_summary', 'weekly', 'monthly'] as const;

export function ReportsView() {
  const t = useTranslations('monitorReports');
  const vertical = useVertical();
  const [gen, setGen] = useState(false);
  const cards = [
    { href: `/reports/${vertical}`, icon: vertical === 'logistics' ? Scale : FileBarChart, key: vertical },
    { href: '/reports/claims', icon: ShieldCheck, key: 'claims' },
    { href: '/reports/digest', icon: FileText, key: 'digest' },
    { href: '/reports/certificates', icon: BadgeCheck, key: 'certificates' },
    { href: '/branches', icon: Building2, key: 'branches' },
    { href: '/footfall', icon: Footprints, key: 'footfall' },
  ] as const;
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button onClick={() => setGen(true)} data-testid="report-generate">
            <Plus aria-hidden />
            {t('generate')}
          </Button>
        }
      />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Summary />
        <Trends />
      </div>
      <h2 className="mb-2 mt-6 text-sm font-semibold">{t('detailed')}</h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => (
          <li key={c.key}>
            <Link href={c.href} className="group flex h-full items-start gap-3 rounded-xl border border-border bg-surface p-4 outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring">
              <c.icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="font-medium">{t(`cards.${c.key}.title`)}</span>
                <span className="text-xs text-muted-foreground">{t(`cards.${c.key}.hint`)}</span>
              </span>
              <ChevronRight className="size-4 text-faint transition-transform group-hover:translate-x-0.5 rtl:rotate-180" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      <h2 className="mb-2 mt-6 text-sm font-semibold">{t('generated')}</h2>
      <Generated />
      {gen ? <GenerateDialog onClose={() => setGen(false)} /> : null}
    </>
  );
}

function Summary() {
  const t = useTranslations('monitorReports');
  const fmt = useFmt();
  const locale = useLocale();
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>('day');
  const q = useQuery({ queryKey: ['summary', period], queryFn: () => api.dailySummary({ period }) });
  const s = q.data;
  return (
    <Section title={t('summary')} actions={<SegmentedControl size="sm" label={t('period')} value={period} onValueChange={setPeriod} options={PERIODS.map((p) => ({ value: p, label: t(`periods.${p}`) }))} />}>
      {q.error && !s ? (
        <MonError error={q.error} onRetry={() => void q.refetch()} compact />
      ) : (
        <div className="grid gap-4">
          {s ? <p className="text-sm leading-relaxed" data-testid="summary-text">{localized(s.text, locale)}</p> : <ListSkeleton rows={2} header={false} />}
          <StatGrid label={t('summary')} className="mb-0">
            <Stat label={t('alertsTotal')} value={fmt.num(s?.stats.alerts_total ?? 0)} loading={q.isPending} hint={s ? t('criticalCount', { count: s.stats.critical }) : undefined} />
            <Stat label={t('acknowledged')} value={fmt.num(s?.stats.acknowledged ?? 0)} loading={q.isPending} />
            <Stat label={t('falseAlarms')} value={fmt.num(s?.stats.false_alarms ?? 0)} loading={q.isPending} />
            <Stat label={t('uptime')} value={fmt.pct(s?.stats.camera_uptime_pct === null || s?.stats.camera_uptime_pct === undefined ? null : s.stats.camera_uptime_pct / 100, 1)} loading={q.isPending} />
          </StatGrid>
          {s?.highlights.length ? (
            <ul className="grid divide-y divide-border rounded-lg border border-border text-sm" aria-label={t('highlights')}>
              {s.highlights.map((h) => (
                <li key={h.alert_id} className="flex items-start gap-3 px-3 py-2.5">
                  <SeverityBadge severity={h.severity} size="sm" className="mt-0.5" />
                  <span className="grid min-w-0 flex-1 gap-0.5 sm:flex sm:items-baseline sm:justify-between sm:gap-3">
                    <Link href={`/alerts/${h.alert_id}`} className="min-w-0 font-medium hover:underline">{localized(h.title, locale)}</Link>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmt.dateTime(h.at)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </Section>
  );
}

function Trends() {
  const t = useTranslations('monitorReports');
  const fmt = useFmt();
  const now = useNow({ updateInterval: 600_000 }).getTime();
  const to = new Date(istMidnight(now) + DAY).toISOString();
  const from = new Date(istMidnight(now) - 29 * DAY).toISOString();
  const rt = useQuery({ queryKey: ['analytics', 'response-times', from], queryFn: () => get('/analytics/response-times', { query: { from, to, bucket: 'day' } }), staleTime: 300_000 });
  const up = useQuery({ queryKey: ['analytics', 'uptime', from], queryFn: () => get('/analytics/cameras/uptime', { query: { from, to } }), staleTime: 300_000 });
  const data = (rt.data?.buckets ?? []).map((b) => ({ label: fmt.date(b.start, { day: 'numeric', month: 'short' }), ack: b.p50_ack_seconds ? Math.round(b.p50_ack_seconds / 6) / 10 : null }));
  const worst = [...(up.data?.cameras ?? [])].sort((a, b) => (a.uptime_pct ?? 101) - (b.uptime_pct ?? 101)).slice(0, 3);
  return (
    <Section title={t('trends')} description={t('trendsHint')}>
      {rt.error && !rt.data ? (
        <MonError error={rt.error} onRetry={() => void rt.refetch()} compact />
      ) : (
        <AreaTrendChart data={data} series={[{ key: 'ack', label: t('ackMinutes'), color: 'var(--chart-1)' }]} label={t('ackLabel')} height={150} loading={rt.isPending} tickEvery={6} format={(v) => `${v}m`} />
      )}
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Stat label={t('ackTypical')} value={fmt.duration(rt.data?.totals.p50_ack_seconds)} loading={rt.isPending} icon={<Timer />} />
        <Stat label={t('fleetUptime')} value={fmt.pct(up.data?.fleet_uptime_pct === null || up.data?.fleet_uptime_pct === undefined ? null : up.data.fleet_uptime_pct / 100, 1)} loading={up.isPending} icon={<Video />} />
      </div>
      {worst.length ? (
        <ul className="mt-3 grid text-xs" aria-label={t('worstCams')}>
          <li className="text-muted-foreground">{t('worstCams')}</li>
          {worst.map((c) => (
            <li key={c.camera_id} className="flex items-center justify-between gap-2">
              <Link href={`/cameras/${c.camera_id}`} className="inline-flex min-h-6 min-w-0 items-center truncate hover:underline">{c.name}</Link>
              <span className="tabular-nums">{fmt.pct(c.uptime_pct === null ? null : c.uptime_pct / 100, 1)} · {t('outages', { count: c.outages })}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

function Generated() {
  const t = useTranslations('monitorReports');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const errMsg = useErrorMessage();
  const q = useGeneratedReports();
  const rows = [...(q.data ?? [])].sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  const download = async (r: GeneratedReport) => {
    try {
      const u = await api.storageUrl('reports', r.storage_key ?? '');
      if (!openSignedUrl(u.url, `${r.kind}-${(r.period_end ?? '').slice(0, 10)}.pdf`)) toast.error(t('downloadBlocked'));
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  if (q.error && !q.data) return <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>;
  if (q.isPending) return <Card><ListSkeleton rows={3} /></Card>;
  if (!rows.length) return <Card><EmptyState icon={<FileText />} title={t('noGenerated')} description={t('noGeneratedHint')} /></Card>;
  return (
    <Card>
      <TableScroll>
        <Table>
          <THead>
            <Tr>
              <Th>{t('cols.kind')}</Th>
              <Th>{t('cols.period')}</Th>
              <Th>{t('cols.language')}</Th>
              <Th>{tg('status')}</Th>
              <Th className="text-end">{t('cols.file')}</Th>
            </Tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <Tr key={r.id}>
                <Td className="font-medium">{t(`kinds.${(GEN_KINDS as readonly string[]).includes(r.kind ?? '') ? (r.kind as 'weekly') : 'weekly'}`)}</Td>
                <Td className="tabular-nums">{fmt.date(r.period_start, { day: 'numeric', month: 'short' })} – {fmt.date(r.period_end)}</Td>
                <Td>{r.locale === 'ta' ? 'தமிழ்' : 'English'}</Td>
                <Td>
                  {r.status === 'ready' ? <Badge size="sm" tone="success">{t('status.ready')}</Badge> : r.status === 'failed' ? <Badge size="sm" tone="danger">{t('status.failed')}</Badge> : <Badge size="sm" tone="info"><Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />{t('status.running')}</Badge>}
                </Td>
                <Td className="text-end">
                  <Button size="sm" variant="ghost" disabled={r.status !== 'ready' || !r.storage_key} onClick={() => void download(r)}>
                    <Download aria-hidden />
                    {tg('download')}
                  </Button>
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      </TableScroll>
    </Card>
  );
}

function GenerateDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('monitorReports');
  const tg = useTranslations('monShared');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const sites = useSites();
  const { activeTenant } = useMe();
  const locale = useLocale();
  const now = useNow().getTime();
  const yesterday = istDay(now - DAY);
  const [kind, setKind] = useState<(typeof GEN_KINDS)[number]>('weekly');
  const [date, setDate] = useState(yesterday);
  const [site, setSite] = useState('all');
  const [lang, setLang] = useState<'en' | 'ta'>(locale === 'ta' ? 'ta' : 'en');
  const m = useMutation({
    mutationFn: () => post('/reports/generate', { body: { kind, date, locale: lang, tenant_id: activeTenant?.id ?? '', ...(site !== 'all' ? { site_id: site } : {}) } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['reports', 'generated'] });
      toast.success(t('genStarted'));
      onClose();
    },
    onError: (e) => {
      noteWriteError(e);
      toast.error(errMsg(e));
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('generate')} description={t('generateHint')} />
        <div className="grid gap-3">
          <Select label={t('cols.kind')} value={kind} onValueChange={(v) => setKind(v as typeof kind)} options={GEN_KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))} />
          <Field label={t('endDate')} error={date > yesterday ? t('futureDate') : undefined}>{(p) => <Input {...p} type="date" max={yesterday} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
          <Select label={tg('site')} value={site} onValueChange={setSite} options={[{ value: 'all', label: tg('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))]} />
          <Select label={t('cols.language')} value={lang} onValueChange={(v) => setLang(v as 'en' | 'ta')} options={[{ value: 'en', label: 'English' }, { value: 'ta', label: 'தமிழ்' }]} />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button loading={m.isPending} disabled={!date || date > yesterday} onClick={() => m.mutate()}>{t('generate')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

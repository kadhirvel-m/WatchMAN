'use client';
import Link from 'next/link';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { ArrowRight, Boxes, CalendarClock, Coins, Handshake, LifeBuoy, Plus, Store, Target, TrendingUp, Trophy } from 'lucide-react';
import { Badge } from '@/components/ds/badge';
import { buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ds/card';
import { ChartLegend, StackedBarChart } from '@/components/ds/charts';
import { ClientOnly } from '@/components/ds/client-only';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { Stat, type StatDelta } from '@/components/ds/stat';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { cn, formatPaise } from '@/lib/utils';
import { MeterRow } from '@/features/dealer-shared/components';
import { LEAD_STAGES, LEAD_TONE, TENANT_TONE, commissionStatus, financialYear, followUpState, isOpenLead, leadStatus, needsAttention, pipelineValuePaise, tenantState, winRate } from '@/features/dealer-shared/model';
import { useCommissions, useCustomers, useDealer, useInventory, useLeads, useTickets } from '@/features/dealer-shared/queries';

const IST = 330 * 60_000;
/** "YYYY-MM" of the IST month `back` months before now. */
export function monthKey(now: number, back = 0): string {
  const d = new Date(now + IST);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - back);
  return d.toISOString().slice(0, 7);
}

export function DealerOverview() {
  const t = useTranslations('dealerPortal');
  const tl = useTranslations('leads');
  const tc = useTranslations('dealerCustomers');
  const f = useFormatter();
  const locale = useLocale();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const { me, can } = useMe();
  const dealer = useDealer();
  const customers = useCustomers();
  const leads = useLeads();
  const commissions = useCommissions();
  const tickets = useTickets(undefined, can('support:read'));
  const stock = useInventory();
  const money = (p: number) => formatPaise(p, locale);

  const rows = commissions.data ?? [];
  const thisMonth = monthKey(now, 1); // commissions accrue for the month just closed
  const sumMonth = (m: string) => rows.filter((c) => c.period_month?.startsWith(m)).reduce((s, c) => s + (c.amount_paise ?? 0), 0);
  const cur = sumMonth(thisMonth);
  const prev = sumMonth(monthKey(now, 2));
  const fy = financialYear(new Date(now).toISOString());
  const paidFy = rows.filter((c) => commissionStatus(c) === 'paid' && c.paid_at && financialYear(c.paid_at) === fy).reduce((s, c) => s + (c.amount_paise ?? 0), 0);
  const pending = rows.filter((c) => commissionStatus(c) !== 'paid').reduce((s, c) => s + (c.amount_paise ?? 0), 0);
  const delta: StatDelta | undefined = prev > 0 ? (() => {
    const pct = Math.round(((cur - prev) / prev) * 100);
    return { text: `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)}%`, direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat', sentiment: pct > 0 ? 'good' : pct < 0 ? 'bad' : 'neutral', basis: t('vsPrevMonth') };
  })() : undefined;

  const months = Array.from({ length: 12 }, (_, i) => monthKey(now, 12 - i));
  const chart = months.map((m) => {
    const inM = rows.filter((c) => c.period_month?.startsWith(m));
    // ₹ thousand, one decimal: the shared chart's y-axis fits about three digits.
    const by = (s: string) => Math.round(inM.filter((c) => commissionStatus(c) === s).reduce((a, c) => a + (c.amount_paise ?? 0), 0) / 10_000) / 10;
    const d = new Date(`${m}-01T00:00:00Z`);
    return { m: f.dateTime(d, { month: 'short' }), title: f.dateTime(d, { month: 'long', year: 'numeric' }), paid: by('paid'), approved: by('approved'), accrued: by('accrued') };
  });
  const series = [
    { key: 'paid', label: t('series.paid'), color: 'var(--chart-1)' },
    { key: 'approved', label: t('series.approved'), color: 'var(--chart-2)' },
    { key: 'accrued', label: t('series.accrued'), color: 'var(--chart-4)' },
  ];

  const allLeads = leads.data ?? [];
  const open = allLeads.filter(isOpenLead);
  const due = open.filter((l) => ['overdue', 'today'].includes(followUpState(l, now))).sort((a, b) => (a.next_follow_up_at ?? '').localeCompare(b.next_follow_up_at ?? ''));
  const rate = winRate(allLeads);
  const stageMax = Math.max(1, ...LEAD_STAGES.map((s) => allLeads.filter((l) => leadStatus(l) === s).length));

  const custs = customers.data ?? [];
  const attention = custs.filter((c) => needsAttention(c, now));
  const openTickets = (tickets.data ?? []).filter((x) => x.status !== 'resolved' && x.status !== 'closed');
  const stockRows = stock.data ?? [];
  const firstName = me.user.full_name.split(' ')[0] ?? '';

  return (
    <div data-testid="dealer-overview">
      <PageHeader
        title={t('title')}
        description={dealer.data?.name ? t('subtitleNamed', { name: firstName, dealer: dealer.data.name }) : t('subtitle')}
        actions={
          <>
            {can('dealer:leads') ? (
              <Link href="/dealer/leads/new" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                <Target aria-hidden /> {t('newLead')}
              </Link>
            ) : null}
            {can('dealer:onboard') ? (
              <Link href="/dealer/onboard" className={buttonVariants({ size: 'sm' })}>
                <Plus aria-hidden /> {t('onboard')}
              </Link>
            ) : null}
          </>
        }
      />
      <ClientOnly fallback={<OverviewSkeleton />}>
        <section aria-label={t('kpis')} className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
          <Stat className="overflow-hidden col-span-2 xl:col-span-1" label={t('kpi.customers')} value={f.number(custs.length)} icon={<Store />} loading={customers.isPending} emphasis={attention.length ? 'warning' : undefined} hint={attention.length ? t('kpi.needAttention', { count: attention.length }) : t('kpi.allHealthy')} />
          <Stat className="overflow-hidden" label={t('kpi.thisMonth')} value={money(cur)} icon={<Coins />} loading={commissions.isPending} delta={delta} hint={t('kpi.monthHint')} />
          <Stat className="overflow-hidden" label={t('kpi.paidFy', { fy })} value={money(paidFy)} icon={<TrendingUp />} loading={commissions.isPending} hint={t('kpi.pending', { amount: money(pending) })} />
          <Stat className="overflow-hidden" label={t('kpi.openLeads')} value={f.number(open.length)} icon={<Target />} loading={leads.isPending} hint={t('kpi.pipelineValue', { amount: money(pipelineValuePaise(allLeads)) })} />
          <Stat className="overflow-hidden" label={t('kpi.winRate')} value={rate === null ? '—' : f.number(rate, { style: 'percent', maximumFractionDigits: 0 })} icon={<Trophy />} loading={leads.isPending} hint={t('kpi.winHint')} />
        </section>

        <div className="mt-4 grid gap-4 xl:grid-cols-12">
          <Card className="xl:col-span-8">
            <CardHeader title={t('earnings')} description={t('earningsHint')} icon={<Coins />} actions={<ChartLegend series={series} className="hidden md:flex" />} />
            <CardContent className="pt-2">
              {commissions.error && !commissions.data ? (
                <ErrorState error={commissions.error} onRetry={() => void commissions.refetch()} compact />
              ) : (
                <StackedBarChart data={chart} series={series} xKey="m" titleKey="title" label={t('earningsLabel', { amount: money(cur) })} height={240} loading={commissions.isPending} emptyText={t('noEarnings')} totalLabel={t('total')} />
              )}
            </CardContent>
            <CardFooter>
              <span>{t('tdsNote')}</span>
              <Link href="/dealer/commissions" className="inline-flex shrink-0 items-center gap-1 font-medium text-primary outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                {t('statement')} <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
              </Link>
            </CardFooter>
          </Card>

          <Card className="xl:col-span-4">
            <CardHeader title={t('pipeline')} description={t('pipelineHint')} icon={<Target />} />
            <CardContent className="grid gap-1 pt-1">
              {leads.isPending ? (
                <LoadingRegion className="grid gap-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-8" />)}</LoadingRegion>
              ) : leads.error && !leads.data ? (
                <ErrorState error={leads.error} onRetry={() => void leads.refetch()} compact />
              ) : allLeads.length === 0 ? (
                <EmptyState compact icon={<Target />} title={t('noPipeline')} description={t('noPipelineHint')} />
              ) : (
                LEAD_STAGES.map((s) => {
                  const xs = allLeads.filter((l) => leadStatus(l) === s);
                  const cams = xs.reduce((a, l) => a + (l.est_cameras ?? 0), 0);
                  return (
                    <MeterRow
                      key={s}
                      label={<Badge tone={LEAD_TONE[s]} size="sm">{tl(`stages.${s}`)}</Badge>}
                      value={xs.length}
                      max={stageMax}
                      display={t('stageCount', { count: xs.length, cameras: cams })}
                      tone={s === 'won' ? 'bg-success' : s === 'lost' ? 'bg-destructive/60' : 'bg-primary'}
                    />
                  );
                })
              )}
            </CardContent>
            <CardFooter>
              <span>{t('pipelineFoot')}</span>
              <Link href="/dealer/leads" className="inline-flex shrink-0 items-center gap-1 font-medium text-primary outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                {t('openPipeline')} <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
              </Link>
            </CardFooter>
          </Card>

          <Card className="xl:col-span-5">
            <CardHeader title={t('myCustomers')} description={t('myCustomersHint', { count: custs.length })} icon={<Store />} />
            {customers.isPending ? (
              <CardContent className="grid gap-2 pt-1"><Skeleton className="h-14" /><Skeleton className="h-14" /></CardContent>
            ) : customers.error && !customers.data ? (
              <ErrorState error={customers.error} onRetry={() => void customers.refetch()} compact />
            ) : custs.length === 0 ? (
              <EmptyState compact icon={<Store />} title={t('noCustomers')} description={t('noCustomersHint')} action={can('dealer:onboard') ? <Link href="/dealer/onboard" className={buttonVariants({ size: 'sm' })}>{t('onboard')}</Link> : undefined} />
            ) : (
              <ul className="divide-y divide-border-subtle px-2 pb-2" data-testid="overview-customers">
                {[...custs].sort((a, b) => Number(needsAttention(b, now)) - Number(needsAttention(a, now))).slice(0, 6).map((c) => {
                  const s = tenantState(c);
                  return (
                    <li key={c.id}>
                      <Link href={`/dealer/customers/${c.id}`} className="flex min-w-0 items-center justify-between gap-3 rounded-md px-2 py-2.5 outline-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring">
                        <span className="grid min-w-0">
                          <span className="truncate text-[13px] font-medium">{c.name}</span>
                          <span className="truncate text-xs text-faint">
                            {tc(`verticals.${c.vertical === 'logistics' ? 'logistics' : 'jewellery'}`)}
                            {s === 'grace' && c.grace_until ? <> · {t('graceUntil')} <Time value={c.grace_until} mode="date" /></> : null}
                            {s === 'shadow' && c.shadow_mode_until ? <> · {t('shadowUntil')} <Time value={c.shadow_mode_until} mode="date" /></> : null}
                          </span>
                        </span>
                        <Badge tone={TENANT_TONE[s]} size="sm">{tc(`statuses.${s}`)}</Badge>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
            <CardFooter>
              <span>{attention.length ? t('attentionFoot', { count: attention.length }) : t('noAttention')}</span>
              <Link href="/dealer/customers" className="inline-flex shrink-0 items-center gap-1 font-medium text-primary outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                {t('allCustomers')} <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
              </Link>
            </CardFooter>
          </Card>

          <Card className="xl:col-span-4">
            <CardHeader title={t('followUps')} description={t('followUpsHint')} icon={<CalendarClock />} actions={due.length ? <Badge tone={due.some((l) => followUpState(l, now) === 'overdue') ? 'danger' : 'warning'} size="sm">{f.number(due.length)}</Badge> : undefined} />
            <CardContent className="pt-1">
              {leads.isPending ? (
                <Skeleton className="h-24" />
              ) : due.length === 0 ? (
                <EmptyState compact icon={<CalendarClock />} title={t('noFollowUps')} />
              ) : (
                <ul className="grid gap-1.5" data-testid="follow-ups">
                  {due.slice(0, 5).map((l) => (
                    <li key={l.id}>
                      <Link href={`/dealer/leads/${l.id}`} className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 outline-none hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
                        <span className="grid min-w-0">
                          <span className="truncate text-[13px] font-medium">{l.business_name}</span>
                          <span className="truncate text-xs text-faint">{[l.contact_name, l.city].filter(Boolean).join(' · ')}</span>
                        </span>
                        <span className={cn('shrink-0 text-xs', followUpState(l, now) === 'overdue' ? 'text-destructive' : 'text-warning')}>
                          {followUpState(l, now) === 'overdue' ? t('overdue') : t('dueToday')} · <Time value={l.next_follow_up_at} mode="relative" />
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 xl:col-span-3">
            <Card>
              <CardHeader title={t('support')} icon={<LifeBuoy />} actions={<Link href="/dealer/support" className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>{t('open')} <ArrowRight className="rtl:rotate-180" aria-hidden /></Link>} />
              <CardContent className="pt-1">
                {!can('support:read') ? null : tickets.isPending ? (
                  <Skeleton className="h-12" />
                ) : tickets.error && !tickets.data ? (
                  <ErrorState error={tickets.error} onRetry={() => void tickets.refetch()} compact />
                ) : (
                  <p className="text-[13px]"><span className="tabular text-2xl font-semibold">{f.number(openTickets.length)}</span> <span className="text-muted-foreground">{t('openTickets', { count: openTickets.length })}</span></p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader title={t('stock')} icon={<Boxes />} actions={<Link href="/dealer/devices" className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>{t('open')} <ArrowRight className="rtl:rotate-180" aria-hidden /></Link>} />
              <CardContent className="grid grid-cols-3 gap-2 pt-1 text-center">
                {stock.error && !stock.data ? (
                  <ErrorState className="col-span-3" error={stock.error} onRetry={() => void stock.refetch()} compact />
                ) : (
                  (['in_stock', 'assigned', 'rma'] as const).map((s) => (
                    <div key={s} className="rounded-lg bg-surface-2 px-1 py-2">
                      <p className={cn('tabular text-lg font-semibold', s === 'rma' && stockRows.some((r) => r.status === 'rma') && 'text-warning')}>{stock.isPending ? '—' : stockRows.filter((r) => r.status === s).length}</p>
                      <p className="text-2xs text-faint">{t(`stockStates.${s}`)}</p>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
            <Link href="/dealer/training" className="flex items-center gap-3 rounded-xl border border-gold/30 bg-gold-muted px-4 py-3 text-[13px] text-gold outline-none hover:brightness-110 focus-visible:outline-2 focus-visible:outline-ring">
              <Handshake className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">{t('trainingNudge')}</span>
              <ArrowRight className="size-3.5 shrink-0 rtl:rotate-180" aria-hidden />
            </Link>
          </div>
        </div>
        <p className="mt-4 text-xs text-faint">{t('privacyNote')}</p>
      </ClientOnly>
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <LoadingRegion>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[124px] rounded-xl" />)}
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-12">
        <Skeleton className="h-[340px] rounded-xl xl:col-span-8" />
        <Skeleton className="h-[340px] rounded-xl xl:col-span-4" />
      </div>
    </LoadingRegion>
  );
}

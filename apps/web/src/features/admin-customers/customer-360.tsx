'use client';
import { useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { parseAsString, useQueryState } from 'nuqs';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { ArrowLeft, Bell, Building2, Cctv, CreditCard, Flag, IndianRupee, LifeBuoy, ScrollText, ShieldAlert, Users } from 'lucide-react';
import { ApiError, api, get, listAll } from '@/lib/api/client';
import type { Page } from '@/lib/api/types';
import { pickLocale } from '@/lib/api/json';
import { formatPaise, cn } from '@/lib/utils';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { AreaTrendChart, DonutChart, ChartLegend } from '@/components/ds/charts';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, PermissionDenied, Skeleton, LoadingRegion } from '@/components/ds/states';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { SEVERITY_ORDER } from '@/components/wm/severity';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { useCrumb } from '@/components/shell/shell-context';
import { KeyValues, PanelCard, TenantStatusBadge, Countdown } from '@/features/admin-shared/components';
import { CameraStateBadge } from '@/features/admin-shared/camera-state';
import { liveSub, mrrOf, tenantCity, useLookups } from '@/features/admin-shared/queries';
import { FALSE_ALARM_TARGET_PER_DAY, aiCostByDay, cameraStates, falseAlarmsPerCamera } from '@/features/admin-overview/metrics';
import { ViewAsForm } from '@/features/admin-support/view-as-form';
import { TenantStatusDialog } from './tenant-status-dialog';

const DAY = 86_400_000;
export const C360_TABS = ['overview', 'health', 'alerts', 'billing', 'users', 'ai', 'tickets', 'audit', 'flags', 'viewas'] as const;

function useTenantList<T>(key: string, tenantId: string, fetcher: (cursor: string | undefined) => Promise<Page<T>>, enabled = true) {
  return useQuery({ queryKey: [key, 'tenant', tenantId], queryFn: () => listAll(fetcher, 10), enabled: enabled && Boolean(tenantId), staleTime: 30_000 });
}

export function Customer360({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const tk = useTranslations('adminKit');
  const { can } = useMe();
  const [tab, setTab] = useQueryState('tab', parseAsString.withDefault('overview'));
  const tenant = useQuery({ queryKey: ['tenants', 'one', id], queryFn: () => api.admin.tenant(id), retry: (n, e) => !(e instanceof ApiError && (e.status === 404 || e.status === 403)) && n < 2 });
  useCrumb(tenant.data?.name);
  const x = tenant.data;

  if (tenant.isPending)
    return (
      <LoadingRegion className="grid gap-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </LoadingRegion>
    );
  if (tenant.error instanceof ApiError && tenant.error.status === 403) return <PermissionDenied />;
  if (tenant.error instanceof ApiError && tenant.error.status === 404)
    return (
      <EmptyState
        title={t('notFound')}
        action={
          <Link href="/admin/tenants" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
            {t('backToList')}
          </Link>
        }
      />
    );
  if (!x) return <ErrorState error={tenant.error} onRetry={() => void tenant.refetch()} />;

  const tabs = C360_TABS.filter((k) => k !== 'viewas' || can('admin:impersonate'));
  return (
    <div data-testid="customer-360">
      <Link href="/admin/tenants" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
        {t('backToList')}
      </Link>
      <PageHeader
        title={x.name ?? ''}
        description={[x.legal_name, tenantCity(x), x.gstin].filter(Boolean).join(' · ')}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <TenantStatusBadge status={x.status} />
            <Badge size="sm" tone={x.vertical === 'logistics' ? 'info' : 'gold'}>
              {tk.has(`vertical.${x.vertical}`) ? tk(`vertical.${x.vertical}`) : x.vertical}
            </Badge>
            {x.status_override && x.status_reason ? <span className="text-xs text-muted-foreground">{t('manual', { reason: x.status_reason })}</span> : null}
          </span>
        }
        actions={
          <>
            {can('admin:tenant_status') ? (
              <TenantStatusDialog
                tenant={x}
                trigger={
                  <Button size="sm" variant="secondary">
                    <ShieldAlert aria-hidden />
                    {t('changeStatus')}
                  </Button>
                }
              />
            ) : null}
          </>
        }
      />
      {x.status === 'grace' || x.status === 'read_only' || x.status === 'paused' ? (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-warning/30 bg-warning-bg px-4 py-2.5 text-[13px] text-warning">
          <CreditCard className="size-4" aria-hidden />
          <span className="flex-1">{t(`dunningNote.${x.status}`)}</span>
          {x.status === 'grace' ? <Countdown to={x.grace_until} /> : null}
        </div>
      ) : null}
      <Tabs value={tabs.includes(tab as (typeof C360_TABS)[number]) ? tab : 'overview'} onValueChange={(v) => void setTab(v === 'overview' ? null : v)}>
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <TabsList aria-label={t('tabsLabel')}>
            {tabs.map((k) => (
              <TabsTrigger key={k} value={k}>
                {t(`tabs.${k}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="overview" className="mt-4">
          <OverviewTab id={id} />
        </TabsContent>
        <TabsContent value="health" className="mt-4">
          <HealthTab id={id} />
        </TabsContent>
        <TabsContent value="alerts" className="mt-4">
          <AlertsTab id={id} />
        </TabsContent>
        <TabsContent value="billing" className="mt-4">
          <BillingTab id={id} />
        </TabsContent>
        <TabsContent value="users" className="mt-4">
          <UsersTab id={id} />
        </TabsContent>
        <TabsContent value="ai" className="mt-4">
          <AiTab id={id} />
        </TabsContent>
        <TabsContent value="tickets" className="mt-4">
          <TicketsTab id={id} />
        </TabsContent>
        <TabsContent value="audit" className="mt-4">
          <AuditTab id={id} />
        </TabsContent>
        <TabsContent value="flags" className="mt-4">
          <FlagsTab id={id} />
        </TabsContent>
        {can('admin:impersonate') ? (
          <TabsContent value="viewas" className="mt-4">
            <Card className="max-w-xl">
              <CardHeader title={t('viewas.title')} description={t('viewas.subtitle', { name: x.name ?? '' })} />
              <CardContent>
                <ViewAsForm tenantId={id} />
              </CardContent>
            </Card>
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

function useTenant(id: string) {
  return useQuery({ queryKey: ['tenants', 'one', id], queryFn: () => api.admin.tenant(id) });
}

function OverviewTab({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const f = useFormatter();
  const locale = useLocale();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const x = useTenant(id).data;
  const look = useLookups();
  const subs = useTenantList('subscriptions', id, (cursor) => get('/subscriptions', { query: { tenant_id: id, limit: 50, ...(cursor ? { cursor } : {}) } }));
  const cams = useTenantList('cameras', id, (cursor) => get('/cameras', { query: { tenant_id: id, limit: 200, ...(cursor ? { cursor } : {}) } }));
  const alerts = useTenantList('alerts', id, (cursor) => get('/alerts', { query: { tenant_id: id, limit: 200, from: new Date(Date.now() - 30 * DAY).toISOString(), ...(cursor ? { cursor } : {}) } }));
  const tickets = useTenantList('support-tickets', id, (cursor) => get('/support-tickets', { query: { tenant_id: id, limit: 100, ...(cursor ? { cursor } : {}) } }));
  const usage = useTenantList('ai-usage', id, (cursor) => get('/ai-usage', { query: { tenant_id: id, limit: 500, from: new Date(Date.now() - 30 * DAY).toISOString(), ...(cursor ? { cursor } : {}) } }));
  const sub = liveSub(subs.data, id);
  const plan = look.plan(sub?.plan_id);
  const st = cameraStates(cams.data ?? []);
  const up = st.online + st.degraded;
  const open = (alerts.data ?? []).filter((a) => a.status === 'open' || a.status === 'acknowledged').length;
  const fa = (alerts.data ?? []).filter((a) => a.status === 'false_alarm').length;
  const camCount = Math.max(1, (cams.data ?? []).length);
  const faRate = fa / 30 / camCount;
  const cost = (usage.data ?? []).reduce((s, u) => s + (u.cost_paise ?? 0), 0);
  const openTickets = (tickets.data ?? []).filter((k) => k.status !== 'resolved' && k.status !== 'closed').length;
  if (!x) return null;
  return (
    <div className="grid gap-4">
      <section aria-label={t('kpis')} className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-5">
        <Stat label={t('kpi.cameras')} icon={<Cctv />} loading={cams.isPending} value={`${up}/${(cams.data ?? []).length}`} emphasis={(cams.data ?? []).length && up / camCount < 0.9 ? 'warning' : undefined} hint={t('kpi.camerasHint', { n: st.offline + st.unreachable + st.auth_failed + st.tampered })} />
        <Stat label={t('kpi.openAlerts')} icon={<Bell />} loading={alerts.isPending} value={f.number(open)} hint={t('kpi.alerts30', { n: (alerts.data ?? []).length })} />
        <Stat label={t('kpi.falseAlarms')} icon={<ShieldAlert />} loading={alerts.isPending || cams.isPending} value={f.number(faRate, { maximumFractionDigits: 2 })} emphasis={faRate > FALSE_ALARM_TARGET_PER_DAY ? 'danger' : 'good'} hint={t('kpi.faHint', { target: FALSE_ALARM_TARGET_PER_DAY })} />
        <Stat label={t('kpi.aiCost')} icon={<IndianRupee />} loading={usage.isPending} value={formatPaise(cost, locale)} hint={t('kpi.aiCostHint')} />
        <Stat label={t('kpi.tickets')} icon={<LifeBuoy />} loading={tickets.isPending} value={f.number(openTickets)} hint={t('kpi.ticketsHint', { n: (tickets.data ?? []).length })} />
      </section>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('profile')} icon={<Building2 />} />
          <CardContent>
            <KeyValues
              items={[
                { label: t('f.legalName'), value: x.legal_name || '—' },
                { label: t('f.gstin'), value: x.gstin || '—', mono: true },
                { label: t('f.state'), value: x.state_code || '—' },
                { label: t('f.billingEmail'), value: x.billing_email || '—' },
                { label: t('f.locale'), value: x.default_locale === 'ta' ? 'தமிழ்' : 'English' },
                { label: t('f.region'), value: x.data_region || '—' },
                { label: t('f.created'), value: <Time value={x.created_at ?? null} mode="date" /> },
                { label: t('f.slug'), value: x.slug || '—', mono: true },
              ]}
            />
          </CardContent>
        </Card>
        <PanelCard title={t('commercial')} icon={<CreditCard />} query={subs}>
          {sub ? (
            <KeyValues
              items={[
                { label: t('f.plan'), value: plan ? pickLocale(plan.name, locale) : '—' },
                { label: t('f.quantity'), value: f.number(sub.quantity ?? 0) },
                { label: t('f.mrr'), value: formatPaise(mrrOf(sub, plan), locale) },
                { label: t('f.subStatus'), value: sub.status ?? '—' },
                { label: t('f.dealer'), value: look.dealerName(sub.dealer_id) || t('direct') },
                { label: t('f.mandate'), value: sub.mandate_status ? `${sub.mandate_provider ?? ''} · ${sub.mandate_status}` : t('noMandate') },
                { label: t('f.periodEnd'), value: <Time value={sub.current_period_end ?? null} mode="date" /> },
                { label: t('f.retention'), value: sub.retention_days ? t('days', { n: sub.retention_days }) : '—' },
              ]}
            />
          ) : (
            <EmptyState compact title={t('noSubscription')} />
          )}
          {x.status === 'shadow' && x.shadow_mode_until ? (
            <p className="mt-3 rounded-lg bg-info-bg px-3 py-2 text-xs text-info">
              {t('shadowEnds')} <Countdown to={x.shadow_mode_until} />
            </p>
          ) : null}
          {x.status_changed_at ? (
            <p className="mt-3 text-xs text-faint">
              {t('statusChanged')} <Time value={x.status_changed_at} mode="relative" />
              {x.status_reason ? ` · ${x.status_reason}` : ''}
            </p>
          ) : null}
          <span className="sr-only">{now}</span>
        </PanelCard>
      </div>
    </div>
  );
}

function HealthTab({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const sites = useTenantList('sites', id, (cursor) => get('/sites', { query: { tenant_id: id, limit: 200, ...(cursor ? { cursor } : {}) } }));
  const cams = useTenantList('cameras', id, (cursor) => get('/cameras', { query: { tenant_id: id, limit: 200, ...(cursor ? { cursor } : {}) } }));
  const st = cameraStates(cams.data ?? []);
  const series = [
    { key: 'online', label: t('health.online'), color: 'var(--success)', value: st.online },
    { key: 'degraded', label: t('health.degraded'), color: 'var(--warning)', value: st.degraded },
    { key: 'down', label: t('health.down'), color: 'var(--chart-critical)', value: st.offline + st.unreachable + st.auth_failed + st.tampered },
  ];
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[18rem_1fr]">
      <PanelCard title={t('health.fleet')} icon={<Cctv />} query={cams}>
        <div className="grid justify-items-center gap-3">
          <DonutChart label={t('health.fleet')} data={series} centerValue={String((cams.data ?? []).length)} centerLabel={t('health.cameras')} size={132} />
          <ChartLegend series={series} className="grid gap-1" />
        </div>
      </PanelCard>
      <PanelCard title={t('health.sites')} icon={<Building2 />} query={sites} bodyClassName="p-0">
        {(sites.data ?? []).length === 0 ? (
          <EmptyState compact title={t('health.noSites')} />
        ) : (
          <div className="divide-y divide-border-subtle">
            {(sites.data ?? []).map((s) => {
              const sc = (cams.data ?? []).filter((c) => c.site_id === s.id);
              return (
                <section key={s.id} aria-label={s.name ?? ''} className="p-4">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <h3 className="text-[13px] font-semibold">{s.name}</h3>
                    <span className="text-xs text-faint">{s.code}</span>
                    <span className="ms-auto text-xs text-muted-foreground">{t('health.siteCams', { up: sc.filter((c) => c.status === 'online' || c.status === 'degraded').length, total: sc.length })}</span>
                  </div>
                  {sc.length === 0 ? (
                    <p className="text-xs text-faint">{t('health.noCameras')}</p>
                  ) : (
                    <ul className="grid gap-1.5 sm:grid-cols-2">
                      {sc.map((c) => (
                        <li key={c.id} className="flex min-w-0 items-center gap-2 rounded-lg border border-border-subtle px-2.5 py-1.5 text-xs">
                          <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
                          <CameraStateBadge status={c.status} />
                          {c.last_frame_at ? <Time value={c.last_frame_at} mode="relative" className="hidden text-faint sm:inline" /> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </PanelCard>
    </div>
  );
}

function AlertsTab({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const ts = useTranslations('severity');
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const alerts = useTenantList('alerts', id, (cursor) => get('/alerts', { query: { tenant_id: id, limit: 200, from: new Date(Date.now() - 30 * DAY).toISOString(), ...(cursor ? { cursor } : {}) } }));
  const cams = useTenantList('cameras', id, (cursor) => get('/cameras', { query: { tenant_id: id, limit: 200, ...(cursor ? { cursor } : {}) } }));
  const camName = new Map((cams.data ?? []).map((c) => [c.id ?? '', c.name ?? '']));
  const fa = falseAlarmsPerCamera(alerts.data ?? [], now, 30);
  const bySev = SEVERITY_ORDER.map((s) => ({ s, n: (alerts.data ?? []).filter((a) => a.severity === s).length }));
  const byStatus = ['open', 'acknowledged', 'resolved', 'false_alarm', 'escalated'].map((s) => ({ s, n: (alerts.data ?? []).filter((a) => a.status === s).length }));
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <PanelCard title={t('alerts.bySeverity')} description={t('alerts.window')} icon={<Bell />} query={alerts}>
        <ul className="grid gap-2">
          {bySev.map(({ s, n }) => (
            <li key={s} className="flex items-center gap-2 text-xs">
              <SeverityBadge severity={s} size="sm" />
              <span className="sr-only">{ts(s)}</span>
              <span className="tabular ms-auto">{n}</span>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          {byStatus.map(({ s, n }) => (
            <Badge key={s} tone="outline" size="sm">
              {t(`alerts.status.${s}`)} · {n}
            </Badge>
          ))}
        </div>
      </PanelCard>
      <PanelCard title={t('alerts.fa')} description={t('alerts.faHint', { target: FALSE_ALARM_TARGET_PER_DAY })} icon={<ShieldAlert />} query={alerts}>
        {fa.length === 0 ? (
          <EmptyState compact title={t('alerts.noFa')} />
        ) : (
          <Table label={t('alerts.fa')}>
            <THead>
              <TR>
                <TH>{t('alerts.camera')}</TH>
                <TH className="text-end">{t('alerts.total')}</TH>
                <TH className="text-end">{t('alerts.perDay')}</TH>
              </TR>
            </THead>
            <TBody>
              {fa.map((r) => (
                <TR key={r.cameraId}>
                  <TD>{camName.get(r.cameraId) || r.cameraId.slice(0, 8)}</TD>
                  <TD className="tabular text-end">{r.total}</TD>
                  <TD className={cn('tabular text-end', r.perDay > FALSE_ALARM_TARGET_PER_DAY && 'font-medium text-sev-high')}>{f.number(r.perDay, { maximumFractionDigits: 2 })}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </PanelCard>
    </div>
  );
}

function BillingTab({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const ti = useTranslations('invoicing.status');
  const locale = useLocale();
  const x = useTenant(id).data;
  const invoices = useTenantList('invoices', id, (cursor) => get('/invoices', { query: { tenant_id: id, limit: 100, ...(cursor ? { cursor } : {}) } }));
  const payments = useTenantList('payments', id, (cursor) => get('/payments', { query: { tenant_id: id, limit: 100, ...(cursor ? { cursor } : {}) } }));
  const outstanding = (invoices.data ?? []).filter((i) => i.status !== 'paid' && i.status !== 'void' && i.status !== 'draft').reduce((s, i) => s + (i.total_paise ?? 0) - (i.amount_paid_paise ?? 0), 0);
  const steps: { key: string; at: string | null | undefined; active: boolean }[] = [
    { key: 'grace', at: x?.grace_until, active: x?.status === 'grace' },
    { key: 'read_only', at: x?.read_only_since, active: x?.status === 'read_only' },
    { key: 'paused', at: x?.paused_since, active: x?.status === 'paused' },
  ];
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_20rem]">
      <PanelCard
        title={t('billing.invoices')}
        description={t('billing.outstanding', { amount: formatPaise(outstanding, locale) })}
        icon={<ScrollText />}
        query={invoices}
        bodyClassName="p-0"
        actions={
          <Link href={`/admin/invoices`} className={buttonVariants({ variant: 'ghost', size: 'xs' })}>
            {t('billing.all')}
          </Link>
        }
      >
        {(invoices.data ?? []).length === 0 ? (
          <EmptyState compact title={t('billing.noInvoices')} />
        ) : (
          <Table label={t('billing.invoices')}>
            <THead>
              <TR>
                <TH>{t('billing.number')}</TH>
                <TH>{t('billing.due')}</TH>
                <TH>{t('billing.status')}</TH>
                <TH className="text-end">{t('billing.total')}</TH>
              </TR>
            </THead>
            <TBody>
              {(invoices.data ?? []).map((i) => (
                <TR key={i.id}>
                  <TD>
                    <Link href={`/admin/invoices/${i.id}`} className="font-mono text-xs hover:underline">
                      {i.number ?? t('billing.draft')}
                    </Link>
                  </TD>
                  <TD>
                    <Time value={i.due_date ?? null} mode="date" />
                  </TD>
                  <TD>
                    <Badge size="sm" tone={i.status === 'paid' ? 'success' : i.status === 'overdue' ? 'danger' : i.status === 'partially_paid' ? 'warning' : 'neutral'}>
                      {ti.has(i.status ?? '') ? ti(i.status ?? '') : i.status}
                    </Badge>
                  </TD>
                  <TD className="tabular text-end">{formatPaise(i.total_paise ?? 0, locale)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </PanelCard>
      <div className="grid content-start gap-4">
        <Card>
          <CardHeader title={t('billing.dunning')} description={t('billing.dunningHint')} />
          <CardContent>
            <ol className="grid gap-3">
              {steps.map((s, i) => (
                <li key={s.key} className="flex gap-3">
                  <span aria-hidden className={cn('mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border text-[10px] font-semibold', s.active ? 'border-warning bg-warning text-background' : s.at ? 'border-border-strong bg-surface-3' : 'border-border text-faint')}>
                    {i + 1}
                  </span>
                  <div className="text-xs">
                    <p className={cn('font-medium', s.active ? 'text-warning' : 'text-foreground')}>{t(`billing.step.${s.key}`)}</p>
                    <p className="text-faint">{s.at ? <Time value={s.at} mode="date" /> : t('billing.notReached')}</p>
                  </div>
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs text-muted-foreground">{t('billing.neverDelete')}</p>
          </CardContent>
        </Card>
        <PanelCard title={t('billing.payments')} query={payments}>
          {(payments.data ?? []).length === 0 ? (
            <p className="text-xs text-faint">{t('billing.noPayments')}</p>
          ) : (
            <ul className="grid gap-2 text-xs">
              {(payments.data ?? []).map((p) => (
                <li key={p.id} className="flex justify-between gap-2">
                  <span>
                    <Time value={p.created_at ?? null} mode="date" /> · {p.method ?? p.provider ?? ''}
                  </span>
                  <span className="tabular">{formatPaise(p.amount_paise ?? 0, locale)}</span>
                </li>
              ))}
            </ul>
          )}
        </PanelCard>
      </div>
    </div>
  );
}

function UsersTab({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const ts = useTranslations('shell');
  const members = useQuery({ queryKey: ['members', id], queryFn: () => api.admin.tenantMembers(id), select: (p) => p.items });
  return (
    <PanelCard title={t('users.title')} description={t('users.subtitle', { n: members.data?.length ?? 0 })} icon={<Users />} query={members} bodyClassName="p-0">
      {(members.data ?? []).length === 0 ? (
        <EmptyState compact title={t('users.empty')} />
      ) : (
        <Table label={t('users.title')}>
          <THead>
            <TR>
              <TH>{t('users.name')}</TH>
              <TH>{t('users.role')}</TH>
              <TH>{t('users.contact')}</TH>
              <TH>{t('users.whatsapp')}</TH>
            </TR>
          </THead>
          <TBody>
            {(members.data ?? []).map((m) => (
              <TR key={m.membership_id}>
                <TD className="font-medium">{m.full_name ?? '—'}</TD>
                <TD>{ts.has(`roles.${m.role_key}`) ? ts(`roles.${m.role_key}`) : m.role_key}</TD>
                <TD className="text-xs text-muted-foreground">
                  {m.email ?? ''}
                  {m.phone_e164 ? <span className="block font-mono">{m.phone_e164}</span> : null}
                </TD>
                <TD>
                  {m.whatsapp_opted_out ? (
                    <Badge size="sm" tone="warning">
                      {t('users.optedOut')}
                    </Badge>
                  ) : m.phone_invalid ? (
                    <Badge size="sm" tone="danger">
                      {t('users.invalid')}
                    </Badge>
                  ) : (
                    <Badge size="sm" tone="success">
                      {t('users.ok')}
                    </Badge>
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </PanelCard>
  );
}

function AiTab({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const f = useFormatter();
  const locale = useLocale();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const usage = useTenantList('ai-usage', id, (cursor) => get('/ai-usage', { query: { tenant_id: id, limit: 500, from: new Date(Date.now() - 30 * DAY).toISOString(), ...(cursor ? { cursor } : {}) } }));
  const days = aiCostByDay(usage.data ?? [], now, 30);
  const byTask = useMemo(() => {
    const m = new Map<string, { calls: number; paise: number }>();
    for (const u of usage.data ?? []) {
      const k = `${u.task ?? '—'}|${u.provider ?? '—'}`;
      const cur = m.get(k) ?? { calls: 0, paise: 0 };
      cur.calls += 1;
      cur.paise += u.cost_paise ?? 0;
      m.set(k, cur);
    }
    return [...m.entries()].sort((a, b) => b[1].paise - a[1].paise);
  }, [usage.data]);
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_22rem]">
      <PanelCard title={t('ai.trend')} description={t('ai.total', { amount: formatPaise(days.reduce((s, d) => s + d.paise, 0), locale) })} icon={<IndianRupee />} query={usage}>
        <AreaTrendChart
          label={t('ai.trend')}
          data={days.map((d) => ({ label: f.dateTime(new Date(d.day), { day: 'numeric', month: 'short' }), cost: d.paise / 100 }))}
          series={[{ key: 'cost', label: t('ai.cost'), color: 'var(--chart-2)' }]}
          format={(v) => formatPaise(v * 100, locale)}
          height={200}
          tickEvery={5}
        />
      </PanelCard>
      <PanelCard title={t('ai.byTask')} query={usage}>
        {byTask.length === 0 ? (
          <EmptyState compact title={t('ai.empty')} />
        ) : (
          <ul className="grid gap-2 text-xs">
            {byTask.map(([k, v]) => {
              const [task, provider] = k.split('|');
              return (
                <li key={k} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium">{task}</span> <span className="text-faint">· {provider}</span>
                  </span>
                  <span className="tabular text-faint">{t('ai.calls', { n: v.calls })}</span>
                  <span className="tabular w-20 text-end">{formatPaise(v.paise, locale)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </PanelCard>
    </div>
  );
}

function TicketsTab({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const tsd = useTranslations('supportDesk');
  const tickets = useTenantList('support-tickets', id, (cursor) => get('/support-tickets', { query: { tenant_id: id, limit: 100, ...(cursor ? { cursor } : {}) } }));
  return (
    <PanelCard title={t('tickets.title')} icon={<LifeBuoy />} query={tickets} bodyClassName="p-0">
      {(tickets.data ?? []).length === 0 ? (
        <EmptyState compact title={t('tickets.empty')} />
      ) : (
        <ul className="divide-y divide-border-subtle">
          {(tickets.data ?? []).map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
              <span className="font-mono text-xs text-faint">#{k.number}</span>
              <Link href={`/admin/support/${k.id}`} className="min-w-0 flex-1 truncate text-[13px] font-medium hover:underline">
                {k.subject}
              </Link>
              <Badge size="sm" tone={k.priority === 'urgent' || k.priority === 'high' ? 'danger' : 'neutral'}>
                {tsd.has(`priority.${k.priority}`) ? tsd(`priority.${k.priority}`) : k.priority}
              </Badge>
              <Badge size="sm" tone="outline">
                {tsd.has(`status.${k.status}`) ? tsd(`status.${k.status}`) : k.status}
              </Badge>
              <Time value={k.created_at ?? null} mode="relative" className="text-xs text-faint" />
            </li>
          ))}
        </ul>
      )}
    </PanelCard>
  );
}

function AuditTab({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const audit = useQuery({ queryKey: ['audit-logs', 'tenant', id], queryFn: () => get('/audit-logs', { query: { tenant_id: id, limit: 50 } }), select: (p) => p.items });
  return (
    <PanelCard
      title={t('audit.title')}
      icon={<ScrollText />}
      query={audit}
      bodyClassName="p-0"
      actions={
        <Link href={`/admin/audit?tenant=${id}`} className={buttonVariants({ variant: 'ghost', size: 'xs' })}>
          {t('audit.all')}
        </Link>
      }
    >
      {(audit.data ?? []).length === 0 ? (
        <EmptyState compact title={t('audit.empty')} />
      ) : (
        <Table label={t('audit.title')}>
          <THead>
            <TR>
              <TH>{t('audit.when')}</TH>
              <TH>{t('audit.action')}</TH>
              <TH>{t('audit.resource')}</TH>
              <TH>{t('audit.actor')}</TH>
            </TR>
          </THead>
          <TBody>
            {(audit.data ?? []).map((a) => (
              <TR key={a.id}>
                <TD className="whitespace-nowrap text-xs">
                  <Time value={a.occurred_at ?? null} />
                </TD>
                <TD className="font-mono text-xs">{a.action}</TD>
                <TD className="text-xs text-muted-foreground">{a.resource_type}</TD>
                <TD className="text-xs text-muted-foreground">{a.actor_type}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </PanelCard>
  );
}

function FlagsTab({ id }: { id: string }) {
  const t = useTranslations('customers.c360');
  const flags = useQuery({ queryKey: ['feature-flags', 'all'], queryFn: () => listAll((cursor) => get('/feature-flags', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })) });
  const rows = (flags.data ?? []).filter((f) => !f.tenant_id || f.tenant_id === id);
  const keys = [...new Set(rows.map((r) => r.key ?? ''))].sort();
  return (
    <PanelCard title={t('flags.title')} description={t('flags.subtitle')} icon={<Flag />} query={flags} bodyClassName="p-0">
      {keys.length === 0 ? (
        <EmptyState compact title={t('flags.empty')} />
      ) : (
        <Table label={t('flags.title')}>
          <THead>
            <TR>
              <TH>{t('flags.key')}</TH>
              <TH>{t('flags.global')}</TH>
              <TH>{t('flags.override')}</TH>
              <TH>{t('flags.effective')}</TH>
            </TR>
          </THead>
          <TBody>
            {keys.map((k) => {
              const g = rows.find((r) => r.key === k && !r.tenant_id);
              const o = rows.find((r) => r.key === k && r.tenant_id === id);
              const eff = o ?? g;
              const on = (r: typeof g): ReactNode => (r ? (r.enabled ? `${t('flags.on')}${r.rollout_percent !== null && r.rollout_percent !== undefined && r.rollout_percent < 100 ? ` · ${r.rollout_percent}%` : ''}` : t('flags.off')) : '—');
              return (
                <TR key={k}>
                  <TD>
                    <Link href={`/admin/flags/${(o ?? g)?.id}`} className="font-mono text-xs hover:underline">
                      {k}
                    </Link>
                    {eff?.is_kill_switch ? (
                      <Badge size="sm" tone="danger" className="ms-2">
                        {t('flags.kill')}
                      </Badge>
                    ) : null}
                  </TD>
                  <TD className="text-xs">{on(g)}</TD>
                  <TD className="text-xs">{on(o)}</TD>
                  <TD>
                    <Badge size="sm" tone={eff?.enabled ? 'success' : 'neutral'}>
                      {eff?.enabled ? t('flags.on') : t('flags.off')}
                    </Badge>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}
    </PanelCard>
  );
}

'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Activity, Camera, HardDrive, LifeBuoy, Lock, MapPin, Plug, ScanEye, Store, UserPlus, Wifi, XCircle } from 'lucide-react';
import { ApiError, get, post } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import type { SiteHealth, Tenant } from '@/lib/api/types';
import { emailSchema, normaliseIndianPhone } from '@/lib/validation/auth';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { Badge, StatusDot } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Field, Input } from '@/components/ds/input';
import { Breadcrumbs, PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { cn, formatPaise } from '@/lib/utils';
import { DefinitionList } from '@/features/dealer-shared/components';
import { TENANT_TONE, commissionStatus, tenantState } from '@/features/dealer-shared/model';
import { useCommissions, useConnectors, useTickets } from '@/features/dealer-shared/queries';
import { cityOf, useDealerSites } from './customers-view';

const HEALTH_TONE = { healthy: 'success', degraded: 'warning', offline: 'danger' } as const;
const forbidden = (e: unknown) => e instanceof ApiError && e.status === 403;

export function CustomerDetail({ id }: { id: string }) {
  const t = useTranslations('dealerCustomers');
  const tp = useTranslations('dealerPortal');
  const locale = useLocale();
  const { can } = useMe();
  const q = useQuery({ queryKey: ['tenants', 'one', id], queryFn: () => get('/tenants/{id}', { params: { id } }), retry: (n, e) => !(e instanceof ApiError && (e.status === 404 || e.status === 403)) && n < 2 });
  const sites = useDealerSites();
  const commissions = useCommissions();
  const [tab, setTab] = useState('overview');

  if (q.isPending) {
    return (
      <LoadingRegion>
        <Skeleton className="mb-6 h-8 w-72" />
        <div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-60 rounded-xl lg:col-span-2" /><Skeleton className="h-60 rounded-xl" /></div>
      </LoadingRegion>
    );
  }
  if (q.error && !q.data) {
    if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403)) {
      return <EmptyState icon={<XCircle />} title={t('notFound')} description={t('notFoundHint')} action={<Link href="/dealer/customers" className={buttonVariants({ size: 'sm', variant: 'secondary' })}>{t('title')}</Link>} />;
    }
    return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  }
  const tn = q.data;
  const state = tenantState(tn);
  const mySites = (sites.data ?? []).filter((s) => s.tenant_id === id);
  const earned = (commissions.data ?? []).filter((c) => c.tenant_id === id);
  const paid = earned.filter((c) => commissionStatus(c) === 'paid').reduce((s, c) => s + (c.amount_paise ?? 0), 0);

  return (
    <>
      <Breadcrumbs label={t('breadcrumb')} items={[{ label: t('title'), href: '/dealer/customers' }, { label: tn.name ?? '' }]} className="mb-2" />
      <PageHeader
        title={tn.name}
        description={[tn.legal_name && tn.legal_name !== tn.name ? tn.legal_name : null, cityOf(tn), t(`verticals.${tn.vertical === 'logistics' ? 'logistics' : 'jewellery'}`)].filter(Boolean).join(' · ')}
        meta={<Badge tone={TENANT_TONE[state]}>{t(`statuses.${state}`)}</Badge>}
        actions={can('support:create') ? <Link href={`/dealer/support?new=1&tenant=${id}`} className={buttonVariants({ size: 'sm', variant: 'secondary' })}><LifeBuoy aria-hidden /> {t('raiseTicket')}</Link> : undefined}
      />
      <StateBanner tenant={tn} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label={t('tabsLabel')} className="max-w-full overflow-x-auto">
          <TabsTrigger value="overview">{t('tabs.overview')}</TabsTrigger>
          <TabsTrigger value="sites" count={mySites.length}>{t('tabs.sites')}</TabsTrigger>
          <TabsTrigger value="recorders">{t('tabs.recorders')}</TabsTrigger>
          <TabsTrigger value="quality">{t('tabs.quality')}</TabsTrigger>
          <TabsTrigger value="tickets">{t('tabs.tickets')}</TabsTrigger>
          <TabsTrigger value="team">{t('tabs.team')}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title={t('account')} icon={<Store />} />
              <CardContent>
                <DefinitionList
                  items={[
                    { label: t('legalName'), value: tn.legal_name },
                    { label: 'GSTIN', value: tn.gstin ? <span className="font-mono text-xs">{tn.gstin}</span> : null },
                    { label: t('cols.status'), value: t(`statuses.${state}`) },
                    { label: t('cols.since'), value: <Time value={tn.created_at} mode="date" /> },
                    { label: t('shadowUntil'), value: tn.shadow_mode_until ? <Time value={tn.shadow_mode_until} mode="date" /> : null },
                    { label: t('graceUntil'), value: tn.grace_until ? <Time value={tn.grace_until} mode="date" /> : null },
                    { label: t('language'), value: tn.default_locale === 'ta' ? 'தமிழ்' : 'English' },
                    { label: t('region'), value: !tn.data_region || tn.data_region === 'in' || tn.data_region.startsWith('ap-south') ? t('regionIn') : tn.data_region },
                  ]}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader title={t('yourEarnings')} />
              <CardContent className="grid gap-2">
                {commissions.isPending ? <Skeleton className="h-10" /> : <p className="tabular text-2xl font-semibold">{formatPaise(paid, locale)}</p>}
                <p className="text-xs text-muted-foreground">{t('earningsHint', { months: earned.length })}</p>
                <Link href="/dealer/commissions" className="text-xs font-medium text-primary hover:underline">{tp('statement')}</Link>
              </CardContent>
            </Card>
          </div>
          <p className="mt-4 text-xs text-faint">{tp('privacyNote')}</p>
        </TabsContent>
        <TabsContent value="sites"><SitesHealth tenantId={id} sites={mySites.map((s) => ({ id: s.id ?? '', name: s.name ?? '', city: String((s.address as Record<string, unknown> | null)?.city ?? '') }))} loading={sites.isPending} /></TabsContent>
        <TabsContent value="recorders"><RecorderHealth tenantId={id} /></TabsContent>
        <TabsContent value="quality"><ImageQuality tenantId={id} /></TabsContent>
        <TabsContent value="tickets"><CustomerTickets tenantId={id} /></TabsContent>
        <TabsContent value="team"><InviteMember tenant={tn} /></TabsContent>
      </Tabs>
    </>
  );
}

function StateBanner({ tenant }: { tenant: Tenant }) {
  const t = useTranslations('dealerCustomers');
  const s = tenantState(tenant);
  if (s === 'active' || s === 'other') return null;
  const tone = s === 'shadow' ? 'border-info/30 bg-info-bg text-info' : s === 'grace' ? 'border-warning/30 bg-warning-bg text-warning' : 'border-destructive/30 bg-destructive-muted text-destructive';
  return <p role="status" className={cn('mb-4 rounded-lg border px-3 py-2 text-[13px]', tone)}>{t(`stateHelp.${s}`)}</p>;
}

function SitesHealth({ tenantId, sites, loading }: { tenantId: string; sites: { id: string; name: string; city: string }[]; loading: boolean }) {
  const t = useTranslations('dealerCustomers');
  const locale = useLocale();
  const health = useQueries({ queries: sites.map((s) => ({ queryKey: ['sites', s.id, 'health'], queryFn: () => get('/sites/{id}/health', { params: { id: s.id } }) })) });
  const connectors = useConnectors();
  if (loading) return <LoadingRegion className="grid gap-3 md:grid-cols-2"><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></LoadingRegion>;
  if (!sites.length) return <EmptyState icon={<MapPin />} title={t('noSites')} description={t('noSitesHint')} />;
  return (
    <div className="grid gap-3 md:grid-cols-2" data-testid="customer-sites">
      {sites.map((s, i) => {
        const h = health[i];
        const d: SiteHealth | undefined = h?.data;
        const conn = (connectors.data ?? []).find((c) => c.site_id === s.id && c.tenant_id === tenantId);
        return (
          <Card key={s.id}>
            <CardHeader title={s.name} description={s.city} icon={<MapPin />} actions={d ? <Badge tone={HEALTH_TONE[d.status]} size="sm">{t(`health.${d.status}`)}</Badge> : null} />
            <CardContent className="grid gap-3">
              {h?.isPending ? <Skeleton className="h-16" /> : h?.error ? <ErrorState compact error={h.error} onRetry={() => void h.refetch()} /> : d ? (
                <>
                  <Progress value={d.cameras_online} max={Math.max(1, d.cameras_total)} label={t('camerasOnline', { online: d.cameras_online, total: d.cameras_total })} tone={d.cameras_online === d.cameras_total ? 'success' : 'warning'} />
                  <p className="tabular text-xs text-muted-foreground">{t('camerasOnline', { online: d.cameras_online, total: d.cameras_total })}</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1"><Activity className="size-3.5" aria-hidden /> {t('heartbeat')} <Time value={d.last_heartbeat_at ?? null} mode="relative" /></span>
                    <span className="inline-flex items-center gap-1"><Wifi className="size-3.5" aria-hidden /> {d.upload_mbps != null ? t('upload', { mbps: d.upload_mbps }) : t('uploadUnknown')}</span>
                    <span className="inline-flex items-center gap-1"><Plug className="size-3.5" aria-hidden /> <StatusDot tone={conn?.status === 'online' ? 'online' : conn?.status === 'offline' ? 'offline' : 'idle'} /> {conn ? t(`connector.${conn.status === 'online' || conn.status === 'offline' ? conn.status : 'pending'}`) : t('connector.none')}</span>
                  </div>
                  {d.issues.length ? (
                    <ul className="grid gap-1.5">
                      {d.issues.map((x, k) => (
                        <li key={k} className="flex items-start gap-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-xs">
                          <Camera className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
                          <span className="min-w-0 flex-1">{pickLocale(x.message, locale)}</span>
                          <Time value={x.since} mode="relative" className="shrink-0 text-faint" />
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-xs text-success">{t('noIssues')}</p>}
                </>
              ) : null}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function Restricted({ title, body }: { title: string; body: string }) {
  return (
    <Card>
      <CardContent className="py-8">
        <EmptyState icon={<Lock />} title={title} description={body} />
      </CardContent>
    </Card>
  );
}

/** BL-02: recorder health. Dealers usually lack camera:read; the summary comes from site health + auto-opened tickets. */
function RecorderHealth({ tenantId }: { tenantId: string }) {
  const t = useTranslations('dealerCustomers');
  const locale = useLocale();
  const recorders = useQuery({ queryKey: ['recorders', 'dealer', tenantId], queryFn: () => get('/recorders', { query: { tenant_id: tenantId } }), retry: false });
  const ids = (recorders.data?.items ?? []).map((r) => r.id ?? '').filter(Boolean);
  const health = useQueries({ queries: ids.map((rid) => ({ queryKey: ['recorders', rid, 'health'], queryFn: () => get('/recorders/{id}/health', { params: { id: rid } }), retry: false })) });
  const tickets = useTickets(tenantId);
  const auto = (tickets.data ?? []).filter((x) => /recorder|dvr|hdd|recording/i.test(x.subject ?? ''));
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="grid content-start gap-3 lg:col-span-2">
        {recorders.isPending ? <Skeleton className="h-40 rounded-xl" /> : forbidden(recorders.error) || health.some((h) => forbidden(h.error)) ? (
          <Restricted title={t('recorders.restricted')} body={t('recorders.restrictedHint')} />
        ) : recorders.error ? <ErrorState error={recorders.error} onRetry={() => void recorders.refetch()} /> : ids.length === 0 ? (
          <EmptyState icon={<HardDrive />} title={t('recorders.none')} />
        ) : (
          (recorders.data?.items ?? []).map((r, i) => {
            const h = health[i]?.data;
            return (
              <Card key={r.id}>
                <CardHeader title={r.name ?? r.model ?? ''} description={[r.vendor, r.model].filter(Boolean).join(' · ')} icon={<HardDrive />} actions={h ? <Badge size="sm" tone={h.status === 'ok' ? 'success' : h.status === 'critical' ? 'danger' : h.status === 'warning' ? 'warning' : 'neutral'}>{t(`recorders.status.${h.status}`)}</Badge> : null} />
                <CardContent className="grid gap-2 text-xs">
                  {h ? (
                    <>
                      {h.hdds.map((d) => <Progress key={d.slot} value={d.capacity_gb - d.free_gb} max={Math.max(1, d.capacity_gb)} label={t('recorders.hdd', { slot: d.slot })} tone={d.status === 'ok' ? 'brand' : 'danger'} />)}
                      <p className="text-muted-foreground">{t('recorders.drift', { s: h.clock_drift_s ?? 0 })}</p>
                      {h.issues.map((x, k) => <p key={k} className="rounded-md bg-warning-bg px-2 py-1 text-warning">{pickLocale(x.fix, locale)}</p>)}
                    </>
                  ) : <Skeleton className="h-12" />}
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
      <Card className="self-start">
        <CardHeader title={t('recorders.autoTickets')} icon={<LifeBuoy />} />
        <CardContent>
          {tickets.isPending ? <Skeleton className="h-12" /> : auto.length === 0 ? <p className="text-xs text-muted-foreground">{t('recorders.noAuto')}</p> : (
            <ul className="grid gap-2">{auto.map((x) => <li key={x.id} className="text-xs"><span className="font-medium">#{x.number}</span> {x.subject} <Badge size="sm" tone="warning">{x.status}</Badge></li>)}</ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** BL-20: image quality. Platform route; dealers see a restricted panel plus auto-opened quality tickets. */
function ImageQuality({ tenantId }: { tenantId: string }) {
  const t = useTranslations('dealerCustomers');
  const q = useQuery({ queryKey: ['quality', tenantId], queryFn: () => get('/analytics/cameras/quality', { query: { tenant_id: tenantId } }), retry: false });
  if (q.isPending) return <Skeleton className="h-40 rounded-xl" />;
  if (forbidden(q.error)) return <Restricted title={t('quality.restricted')} body={t('quality.restrictedHint')} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const cams = q.data.cameras;
  if (!cams.length) return <EmptyState icon={<ScanEye />} title={t('quality.none')} />;
  return (
    <Card>
      <CardHeader title={t('tabs.quality')} description={t('quality.checked')} icon={<ScanEye />} />
      <CardContent>
        <ul className="grid gap-2 sm:grid-cols-2">
          {cams.map((c) => (
            <li key={c.camera_id} className="grid gap-1 rounded-md border border-border p-2.5 text-xs">
              <span className="flex items-center justify-between gap-2"><span className="truncate font-medium">{c.name}</span><Badge size="sm" tone={c.status === 'good' ? 'success' : c.status === 'fair' ? 'warning' : c.status === 'poor' ? 'danger' : 'neutral'}>{t(`quality.status.${c.status}`)}</Badge></span>
              <span className="tabular text-muted-foreground">{t('quality.score', { score: c.score ?? '—', prev: c.previous_score ?? '—' })}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function CustomerTickets({ tenantId }: { tenantId: string }) {
  const t = useTranslations('dealerCustomers');
  const ts = useTranslations('dealerSupport');
  const { can } = useMe();
  const q = useTickets(tenantId, can('support:read'));
  if (!can('support:read')) return <Restricted title={t('ticketsRestricted')} body={t('ticketsRestrictedHint')} />;
  if (q.isPending) return <Skeleton className="h-32 rounded-xl" />;
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const xs = q.data ?? [];
  return (
    <Card>
      <CardHeader title={t('tabs.tickets')} actions={can('support:create') ? <Link href={`/dealer/support?new=1&tenant=${tenantId}`} className={buttonVariants({ size: 'xs' })}>{t('raiseTicket')}</Link> : undefined} />
      {xs.length === 0 ? <EmptyState compact title={t('noTickets')} /> : (
        <ul className="divide-y divide-border-subtle px-4 pb-3">
          {xs.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]">
              <Link href={`/dealer/support?ticket=${x.id}`} className="min-w-0 flex-1 truncate hover:text-primary"><span className="tabular text-faint">#{x.number}</span> {x.subject}</Link>
              <span className="flex items-center gap-2"><Badge size="sm" tone={x.status === 'open' ? 'warning' : x.status === 'resolved' || x.status === 'closed' ? 'success' : 'info'}>{ts.has(`statuses.${x.status}`) ? ts(`statuses.${x.status}`) : x.status}</Badge><Time value={x.updated_at} mode="relative" className="text-xs text-faint" /></span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const inviteSchema = z
  .object({ full_name: z.string().trim().min(2, 'min').max(200, 'max'), phone: z.string().trim().refine((v) => v === '' || normaliseIndianPhone(v) !== null, 'phone'), email: z.union([z.literal(''), emailSchema]), role_key: z.enum(['owner', 'manager', 'staff']) })
  .refine((v) => v.phone !== '' || v.email !== '', { path: ['phone'], message: 'contactRequired' });

function InviteMember({ tenant }: { tenant: Tenant }) {
  const t = useTranslations('dealerCustomers');
  const tv = useTranslations('validation');
  const errMsg = useErrorMessage();
  const [denied, setDenied] = useState(false);
  type V = z.infer<typeof inviteSchema>;
  const form = useForm<V>({ resolver: zodResolver(inviteSchema) as never, defaultValues: { full_name: '', phone: '', email: '', role_key: 'manager' } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) => post('/invitations', { body: { full_name: v.full_name, role_key: v.role_key, scope_type: 'tenant', tenant_id: tenant.id ?? '', locale: tenant.default_locale === 'en' ? 'en' : 'ta', ...(v.phone ? { phone_e164: normaliseIndianPhone(v.phone)! } : {}), ...(v.email ? { email: v.email } : {}) } }),
    onSuccess: () => { toast.success(t('team.sent')); form.reset(); },
    onError: (err) => (forbidden(err) ? setDenied(true) : toast.error(errMsg(err))),
  });
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <Card>
        <CardHeader title={t('team.title')} description={t('team.hint')} icon={<UserPlus />} />
        <CardContent>
          {denied ? <p role="alert" data-testid="invite-denied" className="mb-3 rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">{t('team.denied')}</p> : null}
          <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
            <Field label={t('team.name')} error={e.full_name ? tv(String(e.full_name.message)) : undefined}>{(p) => <Input {...p} {...form.register('full_name')} />}</Field>
            <Field label={t('team.role')}>{(p) => <select {...p} className="h-9 rounded-md border border-border bg-inset px-2.5 text-[13px]" {...form.register('role_key')}>{(['owner', 'manager', 'staff'] as const).map((r) => <option key={r} value={r}>{t(`team.roles.${r}`)}</option>)}</select>}</Field>
            <Field label={t('team.phone')} error={e.phone ? tv(String(e.phone.message)) : undefined}>{(p) => <Input {...p} type="tel" {...form.register('phone')} />}</Field>
            <Field label={t('team.email')} error={e.email ? tv(String(e.email.message)) : undefined}>{(p) => <Input {...p} type="email" {...form.register('email')} />}</Field>
            <div className="sm:col-span-2 sm:text-end"><Button type="submit" loading={m.isPending} disabled={denied}>{t('team.send')}</Button></div>
          </form>
        </CardContent>
      </Card>
      <Card className="self-start"><CardContent className="pt-4 text-xs text-muted-foreground">{t('team.note')}</CardContent></Card>
    </div>
  );
}

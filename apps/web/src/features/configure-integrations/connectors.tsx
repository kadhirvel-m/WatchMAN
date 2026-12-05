'use client';
/**
 * ERP / device connectors: hub (health KPIs, 14-day run chart, grid with bulk pause/resume), add-connector
 * wizard (kind → details → save paused → test → activate), connector detail (overview + test, field mapping
 * with CSV sample preview, CSV upload with per-row errors, settings with write-only credentials, typed-confirm
 * delete, If-Match / 412), run history (retry from retained source, rejected rows) and BL-16 billing
 * exception rules.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations, useFormatter } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Activity, ArrowRight, Boxes, CircleAlert, FileUp, KeyRound, Pause, Play, PlugZap, Plus, Receipt, RotateCcw, Rows3, Scale, Trash2, Truck, Webhook, Wand2 } from 'lucide-react';
import { ApiError, api, del, get, patch, post, put } from '@/lib/api/client';
import type { Integration, IntegrationRun } from '@/lib/api/types';
import { useCrumb } from '@/components/shell/shell-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { StackedBarChart, DonutChart } from '@/components/ds/charts';
import { Radio, RadioGroup, Switch } from '@/components/ds/controls';
import { ConfirmDialog, Dialog, DialogContent, DialogHeader } from '@/components/ds/dialog';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { ErrorState, useErrorMessage } from '@/components/ds/states';
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '@/components/ds/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useExceptionRules, useIntegration, useIntegrationRuns, useIntegrations, useSiteList } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, ifMatch, isConflict, isNotImplemented, KeyValues, LinkButton, Notice, PageSkeleton, problemDetail, SaveBar, Section, StatusBadge, useNowMs, useUrlTab, useWriteAccess } from '@/features/configure-shared/ui';
import { checkCsvFile } from '@/features/integrations/schemas';
import {
  autoMap, connectorHealth, connectorSchema, CONNECTOR_KINDS, cronToSchedule, DEVICE_PROVIDERS, EXCEPTION_KINDS, exceptionIssues, isRetryable, latestRun, mappingIssues, needsEndpoint, parseCsv, readErrors, readMapping, runsByDay, scheduleToCron, SCHEDULES, targetFields, THRESHOLD,
  type ConnectorForm, type ExceptionRuleDraft, type RowError, type ScheduleKey,
} from './model';

const KIND_ICON: Record<string, ReactNode> = { jewellery_erp: <Receipt />, logistics_erp: <Truck />, tally: <Boxes />, csv_import: <FileUp />, eway_bill: <Receipt />, vahan: <Truck />, custom_api: <Scale /> };
const UPLOAD_KINDS = new Set(['csv_import', 'jewellery_erp', 'logistics_erp', 'tally', 'custom_api']);
const MIN = 60_000;

type TestResult = { ok: boolean; status_code?: number | null; latency_ms?: number | null; error?: string | null; tested_at: string };

/** POST /integrations/{id}/test with 501 degradation to a typed "unavailable" result. */
function useConnectorTest(onDone?: (r: TestResult | 'unavailable') => void) {
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const [result, setResult] = useState<TestResult | 'unavailable' | null>(null);
  const m = useMutation({
    mutationFn: (id: string) => post('/integrations/{id}/test', { params: { id } }),
    onSuccess: (r) => { setResult(r); onDone?.(r); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
    onError: (e) => { if (isNotImplemented(e)) { setResult('unavailable'); onDone?.('unavailable'); } else toast.error(errMsg(e)); },
  });
  return { result, run: m.mutate, pending: m.isPending, reset: () => setResult(null) };
}

function TestOutcome({ result }: { result: TestResult | 'unavailable' | null }) {
  const t = useTranslations('connectors');
  if (!result) return null;
  if (result === 'unavailable') return <Notice tone="info" testId="test-result">{t('testUnavailable')}</Notice>;
  return (
    <Notice tone={result.ok ? 'success' : 'danger'} testId="test-result">
      {result.ok ? t('testOk', { ms: result.latency_ms ?? 0 }) : t('testFailed', { error: result.error ?? t('noDetail'), code: String(result.status_code ?? '—') })}
    </Notice>
  );
}

// ---------------------------------------------------------------------------------------------------
// Hub
// ---------------------------------------------------------------------------------------------------
interface HubRow { id: string; name: string; kind: string; provider: string; site: string; status: string; health: ReturnType<typeof connectorHealth>; lastRun: string | null; lastSuccess: string | null; rows24: number; error: string; updatedAt: string | null }

export function IntegrationsHub() {
  const t = useTranslations('connectors');
  const tc = useTranslations('cfgCommon');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('integrations:write');
  const q = useIntegrations();
  const runs = useIntegrationRuns({ limit: 200 });
  const sites = useSiteList();
  const all = useMemo(() => (q.data ?? []).filter((i) => i.kind !== 'webhook'), [q.data]);
  const runList = useMemo(() => runs.data ?? [], [runs.data]);
  const now = useNowMs();
  const rows = useMemo<HubRow[]>(() => all.map((i) => {
    const last = latestRun(runList, i.id ?? '');
    const day = now - 24 * 60 * MIN;
    return {
      id: i.id ?? '', name: i.name ?? '', kind: i.kind ?? '', provider: i.provider ?? '', site: i.site_id ? sites.data?.find((s) => s.id === i.site_id)?.name ?? '—' : tc('tenantWide'),
      status: i.status ?? 'active', health: connectorHealth(i, last), lastRun: last?.started_at ?? null, lastSuccess: i.last_success_at ?? null,
      rows24: runList.filter((r) => r.integration_id === i.id && Date.parse(r.started_at ?? '') >= day).reduce((a, r) => a + (r.rows_upserted ?? 0), 0), error: i.last_error ?? '', updatedAt: i.updated_at ?? null,
    };
  }), [all, runList, sites.data, tc, now]);
  const chart = useMemo(() => runsByDay(runList.filter((r) => all.some((i) => i.id === r.integration_id)), 14, now, locale === 'ta' ? 'ta-IN' : 'en-IN'), [runList, all, locale, now]);
  const setStatus = useMutation({
    mutationFn: async ({ rows: rs, status }: { rows: HubRow[]; status: 'active' | 'paused' }) => {
      for (const r of rs) await patch('/integrations/{id}', { params: { id: r.id }, body: { status }, headers: ifMatch(r.updatedAt) });
      return rs.length;
    },
    onSuccess: (n, v) => { toast.success(t(v.status === 'paused' ? 'pausedN' : 'resumedN', { count: n })); },
    onError: (e) => toast.error(isConflict(e) ? tc('conflict') : errMsg(e)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['integrations'] }),
  });
  const h = useMemo(() => gridColumnHelper<HubRow>(), []);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => <span className="flex items-center gap-2 font-medium"><span aria-hidden className="text-muted-foreground [&_svg]:size-4">{KIND_ICON[c.row.original.kind]}</span>{c.getValue()}</span> }),
    h.accessor('kind', { id: 'kind', filterFn: 'inSet', cell: (c) => <span className="text-xs">{t(`kinds.${c.getValue()}`)}{c.row.original.kind === 'custom_api' && c.row.original.provider ? ` · ${t.has(`providers.${c.row.original.provider}`) ? t(`providers.${c.row.original.provider}`) : c.row.original.provider}` : ''}</span> }),
    h.accessor('site', { id: 'site', filterFn: 'inSet' }),
    h.accessor('health', { id: 'health', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue() === 'healthy' ? 'ok' : c.getValue() === 'never' ? 'unknown' : c.getValue()} label={t(`health.${c.getValue()}`)} size="sm" /> }),
    h.accessor('lastSuccess', { id: 'lastSuccess', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="relative" className="text-xs" /> : <span className="text-xs text-faint">{tc('never')}</span>) }),
    h.accessor('rows24', { id: 'rows24', cell: (c) => <span className="tabular">{c.getValue().toLocaleString(locale === 'ta' ? 'ta-IN' : 'en-IN')}</span> }),
    h.accessor('error', { id: 'error', cell: (c) => (c.getValue() ? <span className="line-clamp-1 text-xs text-destructive" title={c.getValue()}>{c.getValue()}</span> : <span className="text-xs text-faint">—</span>) }),
  ], [h, t, tc, locale]);
  const info: Record<string, GridColumnInfo<HubRow>> = { name: { label: tc('name'), pinned: true }, kind: { label: t('kind') }, site: { label: tc('site') }, health: { label: tc('status') }, lastSuccess: { label: t('lastSuccess'), align: 'end' }, rows24: { label: t('rows24'), align: 'end' }, error: { label: t('lastError') } };
  const attention = rows.filter((r) => r.health === 'failed' || r.health === 'partial').length;
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={access.allowed ? <LinkButton href="/integrations/new" variant="primary" data-testid="add-connector"><Plus aria-hidden />{t('add')}</LinkButton> : undefined} />
      <AccessBanner reason={access.reason} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.connectors')} value={rows.length} icon={<PlugZap />} loading={q.isPending} />
        <Stat label={t('kpi.healthy')} value={rows.filter((r) => r.health === 'healthy').length} icon={<Activity />} loading={q.isPending} emphasis="good" />
        <Stat label={t('kpi.attention')} value={attention} icon={<CircleAlert />} loading={q.isPending || runs.isPending} emphasis={attention ? 'danger' : undefined} />
        <Stat label={t('kpi.rows24')} value={rows.reduce((a, r) => a + r.rows24, 0).toLocaleString(locale === 'ta' ? 'ta-IN' : 'en-IN')} icon={<Rows3 />} loading={runs.isPending} />
      </div>
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Section title={t('runsChart')} description={t('runsChartHint')} className="lg:col-span-2">
          <StackedBarChart data={chart} label={t('runsChart')} height={180} loading={runs.isPending} emptyText={t('noRuns')} series={[{ key: 'succeeded', label: t('runStatus.succeeded'), color: 'var(--success)' }, { key: 'partial', label: t('runStatus.partial'), color: 'var(--chart-high)' }, { key: 'failed', label: t('runStatus.failed'), color: 'var(--chart-critical)' }]} />
        </Section>
        <Section title={t('more')}>
          <nav aria-label={t('more')} className="grid gap-2">
            {([['/webhooks', Webhook, 'webhooks'], ['/api-keys', KeyRound, 'apiKeys'], ['/integrations/exception-rules', Receipt, 'exceptionRules']] as const).map(([href, Icon, k]) => (
              <a key={href} href={href} className="flex items-center gap-3 rounded-lg border border-border p-3 text-sm hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1"><span className="block font-medium">{t(`links.${k}.title`)}</span><span className="block text-xs text-muted-foreground">{t(`links.${k}.desc`)}</span></span>
                <ArrowRight className="size-4 shrink-0 text-faint rtl:rotate-180" aria-hidden />
              </a>
            ))}
          </nav>
        </Section>
      </div>
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={t('title')}
        urlKey="conn"
        csvName="connectors"
        loading={q.isPending}
        error={q.error}
        onRetry={() => void q.refetch()}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        onRowClick={(r) => router.push(`/integrations/${r.id}`)}
        facets={[
          { columnId: 'kind', label: t('kind'), options: CONNECTOR_KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) })) },
          { columnId: 'health', label: tc('status'), options: (['healthy', 'partial', 'failed', 'paused', 'disabled', 'never'] as const).map((k) => ({ value: k, label: t(`health.${k}`) })) },
        ]}
        {...(access.allowed ? {
          bulkActions: (sel: HubRow[], clear: () => void) => (
            <>
              <Button size="xs" variant="secondary" loading={setStatus.isPending} onClick={() => setStatus.mutate({ rows: sel.filter((r) => r.status !== 'paused'), status: 'paused' }, { onSuccess: clear })}><Pause aria-hidden />{t('pause')}</Button>
              <Button size="xs" variant="secondary" loading={setStatus.isPending} onClick={() => setStatus.mutate({ rows: sel.filter((r) => r.status !== 'active'), status: 'active' }, { onSuccess: clear })}><Play aria-hidden />{t('resume')}</Button>
            </>
          ),
        } : {})}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// New connector
// ---------------------------------------------------------------------------------------------------
export function IntegrationNew() {
  const t = useTranslations('connectors');
  const tc = useTranslations('cfgCommon');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const sites = useSiteList();
  const access = useWriteAccess('integrations:write');
  const [created, setCreated] = useState<Integration | null>(null);
  const test = useConnectorTest();
  const form = useForm<ConnectorForm>({
    resolver: zodResolver(connectorSchema),
    defaultValues: { kind: 'jewellery_erp', provider: 'generic', name: '', site_id: 'tenant', schedule: 'hourly', base_url: '', gstin: '', username: '', password: '', api_key: '' },
  });
  const kind = useWatch({ control: form.control, name: 'kind' });
  const provider = useWatch({ control: form.control, name: 'provider' });
  const schedule = useWatch({ control: form.control, name: 'schedule' });
  const save = useMutation({
    mutationFn: (v: ConnectorForm) => post('/integrations', {
      body: {
        kind: v.kind, name: v.name.trim(), provider: v.kind === 'custom_api' ? v.provider : v.kind, status: 'paused', site_id: v.site_id === 'tenant' ? null : v.site_id, schedule_cron: scheduleToCron(v.schedule),
        config: (needsEndpoint(v.kind) ? { base_url: v.base_url } : v.kind === 'eway_bill' ? { gstin: v.gstin.toUpperCase() } : {}) as Record<string, never>,
        ...(v.username || v.password || v.api_key ? { credentials: { ...(v.username ? { username: v.username } : {}), ...(v.password ? { password: v.password } : {}), ...(v.api_key ? { api_key: v.api_key } : {}) } } : {}),
      },
    }),
    onSuccess: (it) => {
      void qc.invalidateQueries({ queryKey: ['integrations'] });
      setCreated(it);
      toast.success(t('created', { name: it.name ?? '' }));
      if (it.kind !== 'csv_import') test.run(it.id ?? '');
    },
    onError: (e) => (e instanceof ApiError && e.status === 409 ? form.setError('name', { message: t('errors.nameTaken') }) : toast.error(errMsg(e))),
  });
  const activate = useMutation({
    mutationFn: () => patch('/integrations/{id}', { params: { id: created!.id! }, body: { status: 'active' }, headers: ifMatch(created!.updated_at) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['integrations'] }); toast.success(t('activated')); router.push(`/integrations/${created!.id}`); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const e = form.formState.errors;
  const err = (m?: string) => (m ? t(`errors.${m}`) : undefined);
  return (
    <>
      <BackLink href="/integrations" label={t('title')} />
      <PageHeader title={t('newTitle')} description={t('newSubtitle')} />
      <AccessBanner reason={access.reason} />
      {created ? (
        <Section title={t('createdTitle', { name: created.name ?? '' })} description={created.kind === 'csv_import' ? t('createdCsv') : t('createdHint')} testId="connector-created">
          <div className="grid gap-3">
            {test.pending ? <p role="status" className="text-sm text-muted-foreground">{t('testing')}</p> : <TestOutcome result={test.result} />}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => activate.mutate()} loading={activate.isPending} data-testid="activate-connector"><Play aria-hidden />{t('activate')}</Button>
              {created.kind !== 'csv_import' ? <Button variant="secondary" onClick={() => test.run(created.id ?? '')} loading={test.pending}><PlugZap aria-hidden />{t('testAgain')}</Button> : null}
              <LinkButton href={`/integrations/${created.id}?tab=mapping`}>{t('mapFields')}</LinkButton>
            </div>
          </div>
        </Section>
      ) : (
        <form noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="grid gap-4">
            <Section title={t('chooseKind')}>
              <Controller control={form.control} name="kind" render={({ field }) => (
                <RadioGroup value={field.value} onValueChange={(v) => { field.onChange(v); if (v === 'csv_import') form.setValue('schedule', 'manual'); }} aria-label={t('chooseKind')} className="grid gap-2 sm:grid-cols-2" data-testid="connector-kind">
                  {CONNECTOR_KINDS.map((k) => (
                    <label key={k} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 has-[[data-state=checked]]:border-brand has-[[data-state=checked]]:bg-brand/5">
                      <Radio value={k} aria-label={t(`kinds.${k}`)} className="mt-0.5" />
                      <span className="min-w-0"><span className="flex items-center gap-1.5 text-sm font-medium [&_svg]:size-4">{KIND_ICON[k]}{t(`kinds.${k}`)}</span><span className="block text-xs text-muted-foreground">{t(`kindHint.${k}`)}</span></span>
                    </label>
                  ))}
                </RadioGroup>
              )} />
              {kind === 'custom_api' ? (
                <Field label={t('provider')} hint={t(`providerHint.${provider}`)} className="mt-3">{(p) => (
                  <Controller control={form.control} name="provider" render={({ field }) => <Select id={p.id} value={field.value} onValueChange={field.onChange} options={DEVICE_PROVIDERS.map((d) => ({ value: d, label: t(`providers.${d}`) }))} className="w-full" />} />
                )}</Field>
              ) : null}
            </Section>
            <Section title={t('details')}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={tc('name')} error={err(e.name?.message)}>{(p) => <Input {...p} {...form.register('name')} placeholder={t('namePlaceholder')} data-testid="connector-name" />}</Field>
                <Field label={tc('site')}>{(p) => <Controller control={form.control} name="site_id" render={({ field }) => <Select id={p.id} value={field.value} onValueChange={field.onChange} options={[{ value: 'tenant', label: tc('tenantWide') }, ...(sites.data ?? []).map((s) => ({ value: s.id!, label: s.name ?? '' }))]} className="w-full" />} />}</Field>
                <Field label={t('schedule')} error={err(e.schedule?.message)} hint={t(`scheduleHint.${schedule}`)}>{(p) => <Controller control={form.control} name="schedule" render={({ field }) => <Select id={p.id} value={field.value} onValueChange={(v) => field.onChange(v as ScheduleKey)} options={SCHEDULES.map((s) => ({ value: s, label: t(`schedules.${s}`) }))} className="w-full" />} />}</Field>
                {needsEndpoint(kind) ? <Field label={t('baseUrl')} hint={t('baseUrlHint')} error={err(e.base_url?.message)}>{(p) => <Input {...p} {...form.register('base_url')} dir="ltr" inputMode="url" placeholder="http://192.168.1.20:9000" data-testid="connector-url" />}</Field> : null}
                {kind === 'eway_bill' ? <Field label={t('gstin')} error={err(e.gstin?.message)}>{(p) => <Input {...p} {...form.register('gstin')} dir="ltr" className="uppercase" placeholder="33AABCL1234F1Z5" />}</Field> : null}
              </div>
            </Section>
            {kind !== 'csv_import' && kind !== 'vahan' ? (
              <Section title={t('credentials')} description={t('credentialsHint')}>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label={t('username')}>{(p) => <Input {...p} {...form.register('username')} autoComplete="off" dir="ltr" />}</Field>
                  <Field label={t('password')}>{(p) => <Input {...p} {...form.register('password')} type="password" autoComplete="new-password" dir="ltr" />}</Field>
                  <Field label={t('apiKey')}>{(p) => <Input {...p} {...form.register('api_key')} type="password" autoComplete="off" dir="ltr" />}</Field>
                </div>
              </Section>
            ) : null}
          </div>
          <aside className="grid content-start gap-4">
            <Section title={t('whatHappens')}>
              <ol className="grid list-decimal gap-2 ps-4 text-sm text-muted-foreground">
                <li>{t('step1')}</li><li>{t('step2')}</li><li>{t('step3')}</li>
              </ol>
            </Section>
            <Button type="submit" loading={save.isPending} disabled={!access.allowed} data-testid="connector-save"><PlugZap aria-hidden />{t('saveAndTest')}</Button>
          </aside>
        </form>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------------------------------
const DETAIL_TABS = ['overview', 'mapping', 'upload', 'settings'] as const;

export function IntegrationDetail({ id }: { id: string }) {
  const q = useIntegration(id);
  useCrumb(q.data?.name ?? null);
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <ConnectorView it={q.data} reload={() => void q.refetch()} />;
}

function ConnectorView({ it, reload }: { it: Integration; reload: () => void }) {
  const t = useTranslations('connectors');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('integrations:write');
  const [tab, setTab] = useUrlTab(DETAIL_TABS, 'overview');
  const runs = useIntegrationRuns({ integration_id: it.id ?? '', limit: 50 });
  const test = useConnectorTest();
  const last = latestRun(runs.data ?? [], it.id ?? '');
  const health = connectorHealth(it, last);
  const toggle = useMutation({
    mutationFn: (on: boolean) => patch('/integrations/{id}', { params: { id: it.id! }, body: { status: on ? 'active' : 'paused' }, headers: ifMatch(it.updated_at) }),
    onSuccess: (_r, on) => { toast.success(t(on ? 'resumedN' : 'pausedN', { count: 1 })); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
    onError: (e) => toast.error(isConflict(e) ? tc('conflict') : errMsg(e)),
  });
  const canUpload = UPLOAD_KINDS.has(it.kind ?? '');
  return (
    <>
      <BackLink href="/integrations" label={t('title')} />
      <PageHeader
        title={it.name ?? ''}
        description={`${t(`kinds.${it.kind ?? 'custom_api'}`)}${it.kind === 'custom_api' && it.provider ? ` · ${t.has(`providers.${it.provider}`) ? t(`providers.${it.provider}`) : it.provider}` : ''}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={health === 'healthy' ? 'ok' : health === 'never' ? 'unknown' : health} label={t(`health.${health}`)} />
            <LinkButton href={`/integrations/${it.id}/runs`}><Activity aria-hidden />{t('runs')}</LinkButton>
            {access.allowed && it.kind !== 'csv_import' ? <Button size="sm" variant="secondary" onClick={() => test.run(it.id ?? '')} loading={test.pending} data-testid="connector-test"><PlugZap aria-hidden />{tc('test')}</Button> : null}
          </div>
        }
      />
      <AccessBanner reason={access.reason} />
      {it.last_error ? <Notice tone="danger" className="mb-4">{t('lastErrorBanner', { error: it.last_error })}</Notice> : null}
      <div className="mb-4"><TestOutcome result={test.result} /></div>
      <Tabs value={tab} onValueChange={(v) => setTab(v as (typeof DETAIL_TABS)[number])}>
        <TabsList aria-label={it.name ?? ''}>
          <TabsTrigger value="overview">{t('tabs.overview')}</TabsTrigger>
          <TabsTrigger value="mapping">{t('tabs.mapping')}</TabsTrigger>
          {canUpload ? <TabsTrigger value="upload">{t('tabs.upload')}</TabsTrigger> : null}
          <TabsTrigger value="settings">{t('tabs.settings')}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="grid gap-4 lg:grid-cols-3">
          <Section title={t('summary')} className="lg:col-span-1">
            <KeyValues items={[
              { label: tc('status'), value: (
                <span className="flex items-center gap-2">
                  <Switch checked={it.status === 'active'} onCheckedChange={(v) => toggle.mutate(v)} disabled={!access.allowed || it.status === 'disabled' || toggle.isPending} aria-label={t('activeToggle')} data-testid="connector-active" />
                  <span className="text-xs">{t(`status.${it.status ?? 'active'}`)}</span>
                </span>
              ) },
              { label: t('schedule'), value: t(`schedules.${cronToSchedule(it.schedule_cron)}`) },
              { label: t('credentials'), value: it.has_credentials ? t('credsSaved') : t('credsNone') },
              { label: t('lastSuccess'), value: it.last_success_at ? <Time value={it.last_success_at} mode="relative" /> : tc('never') },
              { label: tc('created'), value: <Time value={it.created_at} mode="date" /> },
            ]} />
          </Section>
          <Section title={t('recentRuns')} className="lg:col-span-2" actions={<LinkButton href={`/integrations/${it.id}/runs`} size="xs" variant="ghost">{t('allRuns')}</LinkButton>}>
            <RunMiniChart runs={runs.data ?? []} loading={runs.isPending} />
          </Section>
        </TabsContent>
        <TabsContent value="mapping"><MappingEditor it={it} disabled={!access.allowed} reload={reload} /></TabsContent>
        {canUpload ? <TabsContent value="upload"><CsvUploader it={it} disabled={!access.allowed} /></TabsContent> : null}
        <TabsContent value="settings"><ConnectorSettings it={it} disabled={!access.allowed} reload={reload} /></TabsContent>
      </Tabs>
    </>
  );
}

function RunMiniChart({ runs, loading }: { runs: IntegrationRun[]; loading: boolean }) {
  const t = useTranslations('connectors');
  const locale = useLocale();
  const data = [...runs].sort((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? '')).slice(-20).map((r) => ({
    label: new Intl.DateTimeFormat(locale === 'ta' ? 'ta-IN' : 'en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(Date.parse(r.started_at ?? '') || 0),
    upserted: r.rows_upserted ?? 0, rejected: r.rows_rejected ?? 0,
  }));
  return <StackedBarChart data={data} label={t('rowsChart')} height={180} loading={loading} emptyText={t('noRuns')} series={[{ key: 'upserted', label: t('upserted'), color: 'var(--chart-1)' }, { key: 'rejected', label: t('rejected'), color: 'var(--chart-critical)' }]} />;
}

function MappingEditor({ it, disabled, reload }: { it: Integration; disabled: boolean; reload: () => void }) {
  const t = useTranslations('connectors');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fields = targetFields(it.kind, it.provider);
  const saved = useMemo(() => readMapping(it.field_mapping), [it.field_mapping]);
  const [mapping, setMapping] = useState<Record<string, string>>(saved);
  const [sample, setSample] = useState('');
  const [conflict, setConflict] = useState(false);
  const parsed = useMemo(() => parseCsv(sample, 5), [sample]);
  const headers = parsed.headers.length ? parsed.headers : [...new Set(Object.values(mapping))];
  const issues = mappingIssues(fields, mapping, parsed.headers);
  const issueFor = (k: string) => issues.find((i) => i.field === k);
  const dirty = JSON.stringify(mapping) !== JSON.stringify(saved);
  const save = useMutation({
    mutationFn: () => patch('/integrations/{id}', { params: { id: it.id! }, body: { field_mapping: mapping as Record<string, never> }, headers: ifMatch(it.updated_at) }),
    onSuccess: () => { toast.success(t('mappingSaved')); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    const problem = checkCsvFile(file);
    if (problem) return toast.error(t(`errors.${problem}`));
    setSample((await file.slice(0, 64 * 1024).text()));
  };
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Section title={t('sample')} description={t('sampleHint')} actions={<label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs hover:bg-surface-2"><FileUp className="size-3.5" aria-hidden />{t('chooseFile')}<input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => void loadFile(e.target.files?.[0])} /></label>}>
        <Field label={t('pasteSample')}>{(p) => <Textarea {...p} value={sample} onChange={(e) => setSample(e.target.value)} rows={5} dir="ltr" className="font-mono text-xs" placeholder={'bill_no,bill_date,amount,counter\nLJ-24-0912,2026-11-30 18:42,184500,C2'} data-testid="mapping-sample" />}</Field>
        {parsed.headers.length ? (
          <TableScroll className="mt-3">
            <Table aria-label={t('previewLabel')}>
              <THead><Tr>{fields.map((fd) => <Th key={fd.key} className="whitespace-nowrap text-xs">{t.has(`fields.${fd.key}`) ? t(`fields.${fd.key}`) : fd.key}</Th>)}</Tr></THead>
              <TBody>{parsed.rows.map((r, i) => (
                <Tr key={i}>{fields.map((fd) => { const col = parsed.headers.indexOf(mapping[fd.key] ?? ''); return <Td key={fd.key} className="whitespace-nowrap text-xs tabular">{col >= 0 ? r[col] : <span className="text-faint">—</span>}</Td>; })}</Tr>
              ))}</TBody>
            </Table>
          </TableScroll>
        ) : <p className="mt-3 text-xs text-muted-foreground">{t('noSample')}</p>}
      </Section>
      <Section title={t('mapping')} description={t('mappingHint')} actions={parsed.headers.length && !disabled ? <Button size="xs" variant="ghost" onClick={() => setMapping(autoMap(fields, parsed.headers, mapping))} data-testid="auto-map"><Wand2 aria-hidden />{t('autoMap')}</Button> : undefined}>
        {conflict ? <ConflictNotice onReload={() => { setConflict(false); reload(); }} className="mb-3" /> : null}
        <div className="grid gap-3" data-testid="mapping-fields">
          {fields.map((fd) => {
            const issue = issueFor(fd.key);
            const label = `${t.has(`fields.${fd.key}`) ? t(`fields.${fd.key}`) : fd.key}${fd.required ? ' *' : ''}`;
            return (
              <Field key={fd.key} label={label} error={issue ? t(`mapIssue.${issue.code}`) : undefined} className="grid-cols-1">
                {(p) => headers.length ? (
                  <Select id={p.id} value={mapping[fd.key] ?? '__none'} onValueChange={(v) => setMapping((m) => { const n = { ...m }; if (v === '__none') delete n[fd.key]; else n[fd.key] = v; return n; })} disabled={disabled} options={[{ value: '__none', label: t('notMapped') }, ...headers.map((h) => ({ value: h, label: h }))]} className="w-full" />
                ) : (
                  <Input {...p} value={mapping[fd.key] ?? ''} onChange={(e) => setMapping((m) => ({ ...m, [fd.key]: e.target.value }))} disabled={disabled} dir="ltr" placeholder={t('columnName')} />
                )}
              </Field>
            );
          })}
        </div>
      </Section>
      <div className="lg:col-span-2">
        <SaveBar dirty={dirty} saving={save.isPending} disabled={disabled || issues.length > 0} onReset={() => setMapping(saved)} onSave={() => save.mutate()} />
      </div>
    </div>
  );
}

function CsvUploader({ it, disabled }: { it: Integration; disabled: boolean }) {
  const t = useTranslations('connectors');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ read: number; upserted: number; rejected: number; errors: RowError[] } | null>(null);
  const up = useMutation({
    mutationFn: async (f: File) => api.uploadIntegrationCsv(it.id ?? '', await f.text()),
    onSuccess: (r) => {
      setResult({ read: r.rows_read ?? 0, upserted: r.rows_upserted ?? 0, rejected: r.rows_rejected ?? 0, errors: readErrors(r.errors) });
      void qc.invalidateQueries({ queryKey: ['integration-runs'] });
      void qc.invalidateQueries({ queryKey: ['integrations'] });
      toast.success(t('imported', { n: r.rows_upserted ?? 0 }));
    },
    onError: (e) => setError(problemDetail(e) ?? errMsg(e)),
  });
  return (
    <Section title={t('uploadTitle')} description={t('uploadHint')}>
      <form noValidate className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const p = checkCsvFile(file); if (p) return setError(t(`errors.${p}`)); setError(null); up.mutate(file!); }}>
        <Field label={t('csvFile')} error={error ?? undefined} className="min-w-0 flex-1">{(p) => <Input {...p} type="file" accept=".csv,text/csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setError(null); }} disabled={disabled} data-testid="csv-file" />}</Field>
        <Button type="submit" loading={up.isPending} disabled={disabled} data-testid="csv-upload"><FileUp aria-hidden />{t('upload')}</Button>
      </form>
      {result ? (
        <div className="mt-4 grid gap-3" data-testid="upload-result">
          <div className="grid grid-cols-3 gap-3">
            <Stat label={t('read')} value={result.read} />
            <Stat label={t('upserted')} value={result.upserted} emphasis="good" />
            <Stat label={t('rejected')} value={result.rejected} emphasis={result.rejected ? 'danger' : undefined} />
          </div>
          {result.errors.length ? <RowErrors errors={result.errors} /> : null}
        </div>
      ) : null}
    </Section>
  );
}

function RowErrors({ errors }: { errors: RowError[] }) {
  const t = useTranslations('connectors');
  return (
    <TableScroll>
      <Table aria-label={t('rowErrors')}>
        <THead><Tr><Th className="w-20">{t('row')}</Th><Th>{t('problem')}</Th></Tr></THead>
        <TBody>{errors.map((e, i) => <Tr key={i}><Td className="tabular">{e.row || '—'}</Td><Td className="text-sm">{e.error}</Td></Tr>)}</TBody>
      </Table>
    </TableScroll>
  );
}

function ConnectorSettings({ it, disabled, reload }: { it: Integration; disabled: boolean; reload: () => void }) {
  const t = useTranslations('connectors');
  const tc = useTranslations('cfgCommon');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const sites = useSiteList();
  const initial = { name: it.name ?? '', site: it.site_id ?? 'tenant', schedule: cronToSchedule(it.schedule_cron), baseUrl: String((it.config as Record<string, unknown> | null)?.base_url ?? '') };
  const [v, setV] = useState(initial);
  const [creds, setCreds] = useState({ username: '', password: '', api_key: '' });
  const [conflict, setConflict] = useState(false);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const dirty = JSON.stringify(v) !== JSON.stringify(initial) || Object.values(creds).some(Boolean);
  const save = useMutation({
    mutationFn: () => patch('/integrations/{id}', {
      params: { id: it.id! }, headers: ifMatch(it.updated_at),
      body: {
        name: v.name.trim(), site_id: v.site === 'tenant' ? null : v.site, schedule_cron: scheduleToCron(v.schedule),
        ...(needsEndpoint(it.kind ?? '') ? { config: { ...(it.config as Record<string, unknown>), base_url: v.baseUrl } as unknown as Record<string, never> } : {}),
        ...(Object.values(creds).some(Boolean) ? { credentials: Object.fromEntries(Object.entries(creds).filter(([, x]) => x)) } : {}),
      },
    }),
    onSuccess: () => { toast.success(t('settingsSaved')); setCreds({ username: '', password: '', api_key: '' }); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const remove = useMutation({
    mutationFn: () => del('/integrations/{id}', { params: { id: it.id! } }),
    onSuccess: () => { toast.success(t('deleted', { name: it.name ?? '' })); void qc.invalidateQueries({ queryKey: ['integrations'] }); router.push('/integrations'); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const submit = () => {
    if (v.name.trim().length < 2) return setNameErr(t('errors.nameShort'));
    if (needsEndpoint(it.kind ?? '') && !/^https?:\/\/\S+$/.test(v.baseUrl)) return toast.error(t('errors.url'));
    save.mutate();
  };
  return (
    <div className="grid gap-4">
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); reload(); }} /> : null}
      <Section title={t('details')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tc('name')} error={nameErr ?? undefined}>{(p) => <Input {...p} value={v.name} onChange={(e) => { setV({ ...v, name: e.target.value }); setNameErr(null); }} disabled={disabled} />}</Field>
          <Field label={tc('site')}>{(p) => <Select id={p.id} value={v.site} onValueChange={(s) => setV({ ...v, site: s })} disabled={disabled} options={[{ value: 'tenant', label: tc('tenantWide') }, ...(sites.data ?? []).map((s) => ({ value: s.id!, label: s.name ?? '' }))]} className="w-full" />}</Field>
          <Field label={t('schedule')} hint={t(`scheduleHint.${v.schedule}`)}>{(p) => <Select id={p.id} value={v.schedule} onValueChange={(s) => setV({ ...v, schedule: s as ScheduleKey })} disabled={disabled || it.kind === 'csv_import'} options={SCHEDULES.map((s) => ({ value: s, label: t(`schedules.${s}`) }))} className="w-full" />}</Field>
          {needsEndpoint(it.kind ?? '') ? <Field label={t('baseUrl')} hint={t('baseUrlHint')}>{(p) => <Input {...p} value={v.baseUrl} onChange={(e) => setV({ ...v, baseUrl: e.target.value })} disabled={disabled} dir="ltr" inputMode="url" />}</Field> : null}
        </div>
      </Section>
      {it.kind !== 'csv_import' && it.kind !== 'vahan' ? (
        <Section title={t('credentials')} description={it.has_credentials ? t('credsReplaceHint') : t('credentialsHint')}>
          <div className="grid gap-4 sm:grid-cols-3">
            {(['username', 'password', 'api_key'] as const).map((k) => (
              <Field key={k} label={t(k === 'api_key' ? 'apiKey' : k)}>{(p) => <Input {...p} value={creds[k]} onChange={(e) => setCreds({ ...creds, [k]: e.target.value })} type={k === 'username' ? 'text' : 'password'} autoComplete="new-password" placeholder={it.has_credentials ? '••••••••' : ''} disabled={disabled} dir="ltr" />}</Field>
            ))}
          </div>
        </Section>
      ) : null}
      <SaveBar dirty={dirty} saving={save.isPending} disabled={disabled} onReset={() => { setV(initial); setCreds({ username: '', password: '', api_key: '' }); }} onSave={submit} />
      <Section title={t('danger')} description={t('deleteHint')}>
        <ConfirmDialog
          trigger={<Button variant="secondary" disabled={disabled} className="text-destructive" data-testid="connector-delete"><Trash2 aria-hidden />{t('delete')}</Button>}
          title={t('deleteTitle', { name: it.name ?? '' })}
          description={t('deleteDesc')}
          confirmLabel={tc('delete')}
          confirmText={it.name ?? 'DELETE'}
          tone="danger"
          onConfirm={() => remove.mutateAsync()}
        />
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------------
interface RunRow { id: string; started: string | null; trigger: string; status: string; read: number; upserted: number; rejected: number; duration: number | null; retryOf: string | null; run: IntegrationRun }

export function IntegrationRuns({ id }: { id: string }) {
  const t = useTranslations('connectors');
  const tc = useTranslations('cfgCommon');
  const it = useIntegration(id);
  useCrumb(it.data?.name ?? null);
  const runs = useIntegrationRuns({ integration_id: id, limit: 200 });
  const [open, setOpen] = useState<IntegrationRun | null>(null);
  const rows = useMemo<RunRow[]>(() => (runs.data ?? []).map((r) => {
    const s = Date.parse(r.started_at ?? ''); const f = Date.parse(r.finished_at ?? '');
    return { id: r.id ?? '', started: r.started_at ?? null, trigger: r.trigger ?? '', status: r.status ?? '', read: r.rows_read ?? 0, upserted: r.rows_upserted ?? 0, rejected: r.rows_rejected ?? 0, duration: Number.isNaN(s) || Number.isNaN(f) ? null : Math.max(0, Math.round((f - s) / 1000)), retryOf: r.retry_of ?? null, run: r };
  }), [runs.data]);
  const h = useMemo(() => gridColumnHelper<RunRow>(), []);
  const columns = useMemo(() => [
    h.accessor('started', { id: 'started', cell: (c) => <Time value={c.getValue()} className="text-xs" /> }),
    h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue()} label={t.has(`runStatus.${c.getValue()}`) ? t(`runStatus.${c.getValue()}`) : c.getValue()} size="sm" /> }),
    h.accessor('trigger', { id: 'trigger', filterFn: 'inSet', cell: (c) => <span className="text-xs">{t.has(`trigger.${c.getValue()}`) ? t(`trigger.${c.getValue()}`) : c.getValue()}{c.row.original.retryOf ? <Badge tone="outline" size="sm" className="ms-1">{t('retry')}</Badge> : null}</span> }),
    h.accessor('read', { id: 'read', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
    h.accessor('upserted', { id: 'upserted', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
    h.accessor('rejected', { id: 'rejected', cell: (c) => <span className={`tabular ${c.getValue() ? 'text-destructive' : ''}`}>{c.getValue()}</span> }),
    h.accessor('duration', { id: 'duration', cell: (c) => <span className="tabular text-xs">{c.getValue() == null ? '—' : tc('dur.s', { n: c.getValue()! })}</span> }),
  ], [h, t, tc]);
  const info: Record<string, GridColumnInfo<RunRow>> = { started: { label: t('started'), pinned: true }, status: { label: tc('status') }, trigger: { label: t('triggerCol') }, read: { label: t('read'), align: 'end' }, upserted: { label: t('upserted'), align: 'end' }, rejected: { label: t('rejected'), align: 'end' }, duration: { label: t('duration'), align: 'end' } };
  const ok = rows.filter((r) => r.status === 'succeeded').length;
  if (it.error) return <ErrorState error={it.error} onRetry={() => void it.refetch()} />;
  return (
    <>
      <BackLink href={`/integrations/${id}`} label={it.data?.name ?? t('title')} />
      <PageHeader title={t('runsTitle', { name: it.data?.name ?? '' })} description={t('runsSubtitle')} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.runs')} value={rows.length} loading={runs.isPending} />
        <Stat label={t('kpi.successRate')} value={rows.length ? `${Math.round((ok / rows.length) * 100)}%` : '—'} loading={runs.isPending} emphasis={rows.length && ok / rows.length < 0.9 ? 'warning' : 'good'} />
        <Stat label={t('upserted')} value={rows.reduce((a, r) => a + r.upserted, 0)} loading={runs.isPending} />
        <Stat label={t('rejected')} value={rows.reduce((a, r) => a + r.rejected, 0)} loading={runs.isPending} emphasis={rows.some((r) => r.rejected) ? 'danger' : undefined} />
      </div>
      <Section title={t('rowsChart')} className="mb-4"><RunMiniChart runs={runs.data ?? []} loading={runs.isPending} /></Section>
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={t('runs')}
        urlKey="runs"
        csvName="connector-runs"
        loading={runs.isPending}
        error={runs.error}
        onRetry={() => void runs.refetch()}
        emptyTitle={t('noRuns')}
        emptyDescription={t('noRunsHint')}
        onRowClick={(r) => setOpen(r.run)}
        facets={[
          { columnId: 'status', label: tc('status'), options: ['succeeded', 'partial', 'failed', 'running'].map((s) => ({ value: s, label: t(`runStatus.${s}`) })) },
          { columnId: 'trigger', label: t('triggerCol'), options: ['upload', 'schedule', 'webhook', 'manual'].map((s) => ({ value: s, label: t(`trigger.${s}`) })) },
        ]}
      />
      {open ? <RunDialog run={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

export function RunDialog({ run, onClose, redeliver }: { run: IntegrationRun; onClose: () => void; redeliver?: boolean }) {
  const fmtDate = useFormatter();
  const t = useTranslations('connectors');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('integrations:write');
  const errors = readErrors(run.errors);
  const retry = useMutation({
    mutationFn: () => post('/integration-runs/{id}/retry', { params: { id: run.id! } }),
    onSuccess: (r) => { toast.success(t(redeliver ? 'redelivered' : 'retried', { n: r.rows_upserted ?? 0 })); void qc.invalidateQueries({ queryKey: ['integration-runs'] }); onClose(); },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 409 ? problemDetail(e) ?? t('notRetryable') : errMsg(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('runTitle')} description={run.started_at ? fmtDate.dateTime(new Date(run.started_at), { dateStyle: 'medium', timeStyle: 'short' }) : undefined} />
        <div className="grid gap-4" data-testid="run-detail">
          <div className="grid grid-cols-3 gap-3">
            <Stat label={t('read')} value={run.rows_read ?? 0} />
            <Stat label={t('upserted')} value={run.rows_upserted ?? 0} />
            <Stat label={t('rejected')} value={run.rows_rejected ?? 0} emphasis={run.rows_rejected ? 'danger' : undefined} />
          </div>
          {errors.length ? <RowErrors errors={errors} /> : <p className="text-sm text-muted-foreground">{t('noRowErrors')}</p>}
          {['failed', 'partial'].includes(run.status ?? '') ? (
            isRetryable(run) ? (
              <Button onClick={() => retry.mutate()} loading={retry.isPending} disabled={!access.allowed} data-testid="run-retry"><RotateCcw aria-hidden />{t(redeliver ? 'redeliver' : 'retryRun')}</Button>
            ) : <Notice tone="warning">{t('noSource')}</Notice>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------
// BL-16 billing exception rules
// ---------------------------------------------------------------------------------------------------
export function ExceptionRules() {
  const q = useExceptionRules();
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <ExceptionRulesEditor key={q.data.updated_at ?? ''} data={q.data} />;
}

function ExceptionRulesEditor({ data }: { data: NonNullable<ReturnType<typeof useExceptionRules>['data']> }) {
  const t = useTranslations('exceptionRules');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('integrations:write');
  const initial = useMemo<ExceptionRuleDraft[]>(() => EXCEPTION_KINDS.map((k) => {
    const r = data.rules.find((x) => x.kind === k);
    return { key: r?.key ?? k, kind: k, enabled: r?.enabled ?? false, threshold: r?.threshold ?? THRESHOLD[k]?.def ?? null };
  }), [data]);
  const [rules, setRules] = useState(initial);
  const [digest, setDigest] = useState(data.digest_whatsapp);
  const issues = exceptionIssues(rules);
  const dirty = JSON.stringify(rules) !== JSON.stringify(initial) || digest !== data.digest_whatsapp;
  const recent = useQuery({ queryKey: ['billing-exceptions', 'recent'], queryFn: () => get('/billing-exceptions', { query: { limit: 200 } }), select: (r) => r.items, retry: false });
  const counts = EXCEPTION_KINDS.map((k, i) => ({ key: k, label: t(`kinds.${k}`), value: (recent.data ?? []).filter((x) => x.rule_key === k || x.rule_key.startsWith(`${k}`)).length, color: `var(--chart-${(i % 5) + 1})` }));
  const save = useMutation({
    mutationFn: () => put('/billing-exception-rules', { body: { digest_whatsapp: digest, rules: rules.map((r) => ({ key: r.key, kind: r.kind, enabled: r.enabled, ...(THRESHOLD[r.kind] && r.threshold != null ? { threshold: r.threshold } : {}) })) } }),
    onSuccess: () => { toast.success(t('saved')); void qc.invalidateQueries({ queryKey: ['billing-exception-rules'] }); },
    onError: (e) => toast.error(isNotImplemented(e) ? tc('notImplemented') : errMsg(e)),
  });
  const upd = (key: string, patchR: Partial<ExceptionRuleDraft>) => setRules((rs) => rs.map((r) => (r.key === key ? { ...r, ...patchR } : r)));
  return (
    <>
      <BackLink href="/integrations" label={t('back')} />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <AccessBanner reason={access.reason} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Section title={t('rules')} description={t('rulesHint')} testId="exception-rules">
          <ul className="grid gap-3">
            {rules.map((r) => {
              const spec = THRESHOLD[r.kind];
              const issue = issues[r.key];
              return (
                <li key={r.key} className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                  <div className="flex items-start gap-3">
                    <Switch checked={r.enabled} onCheckedChange={(v) => upd(r.key, { enabled: v })} disabled={!access.allowed} aria-label={t(`kinds.${r.kind}`)} data-testid={`exception-${r.kind}`} className="mt-0.5" />
                    <div className="min-w-0"><p className="text-sm font-medium">{t(`kinds.${r.kind}`)}</p><p className="text-xs text-muted-foreground">{t(`hints.${r.kind}`)}</p></div>
                  </div>
                  {spec ? (
                    <Field label={t(spec.unit === 'pct' ? 'thresholdPct' : 'thresholdInr')} error={issue ? t(`issue.${issue}`, { min: spec.min, max: spec.max }) : undefined} className="sm:w-44">
                      {(p) => <Input {...p} type="number" inputMode="decimal" min={spec.min} max={spec.max} value={r.threshold ?? ''} onChange={(e) => upd(r.key, { threshold: e.target.value === '' ? null : Number(e.target.value) })} disabled={!access.allowed || !r.enabled} leading={spec.unit === 'inr' ? '₹' : undefined} trailing={spec.unit === 'pct' ? '%' : undefined} data-testid={`threshold-${r.kind}`} />}
                    </Field>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <label className="mt-4 flex items-start gap-3 rounded-lg bg-surface-2 p-3">
            <Switch checked={digest} onCheckedChange={setDigest} disabled={!access.allowed} aria-label={t('digest')} className="mt-0.5" />
            <span><span className="block text-sm font-medium">{t('digest')}</span><span className="block text-xs text-muted-foreground">{t('digestHint')}</span></span>
          </label>
        </Section>
        <aside className="grid content-start gap-4">
          <Section title={t('last30')}>
            {recent.error ? <p className="text-xs text-muted-foreground">{t('noAccess')}</p> : (
              <div className="flex flex-col items-center gap-3">
                <DonutChart data={counts} label={t('last30')} centerValue={counts.reduce((a, c) => a + c.value, 0)} centerLabel={t('flagged')} loading={recent.isPending} emptyText={t('none')} />
                <ul className="grid w-full gap-1 text-xs">{counts.filter((c) => c.value).map((c) => <li key={c.key} className="flex justify-between gap-2"><span className="flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full" style={{ background: c.color }} />{c.label}</span><span className="tabular">{c.value}</span></li>)}</ul>
              </div>
            )}
          </Section>
          <Card className="p-4 text-xs text-muted-foreground">{t('csvFirst')}</Card>
        </aside>
      </div>
      <SaveBar dirty={dirty} saving={save.isPending} disabled={!access.allowed || Object.keys(issues).length > 0} onReset={() => { setRules(initial); setDigest(data.digest_whatsapp); }} onSave={() => save.mutate()} />
    </>
  );
}


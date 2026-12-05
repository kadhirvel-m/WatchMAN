'use client';
/**
 * API keys (list with lifecycle state, last-used IP, typed-confirm revoke; create with scopes ⊆ own grants,
 * TTL ≤ 366 days, CIDR allow-list and a reveal-once secret) and outbound webhooks (list with delivery health,
 * create with https/public-host validation and a reveal-once signing secret; detail with event selection,
 * test delivery, secret rotation, delivery log + redeliver, typed-confirm delete).
 */
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations, useFormatter } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Ban, Copy, KeyRound, Plus, RefreshCw, Send, ShieldCheck, Trash2, Webhook } from 'lucide-react';
import { ApiError, del, patch, post } from '@/lib/api/client';
import type { ApiKey, Integration, IntegrationRun } from '@/lib/api/types';
import { GATEWAY_PERMISSION_MAP } from '@/lib/rbac/gateway-adapter';
import type { Permission } from '@/lib/rbac/permissions';
import { useMe } from '@/components/common/me-context';
import { useCrumb } from '@/components/shell/shell-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { DonutChart, StackedBarChart } from '@/components/ds/charts';
import { Checkbox, Switch } from '@/components/ds/controls';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { ErrorState, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { API_KEY_SCOPES } from '@/features/integrations/schemas';
import { useApiKeys, useIntegration, useIntegrationRuns, useIntegrations, usePermissionCatalog, useSiteList } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, copyText, ifMatch, isConflict, isNotImplemented, KeyValues, LinkButton, Notice, PageSkeleton, SaveBar, Section, StatusBadge, useNowMs, useUrlTab, useWriteAccess } from '@/features/configure-shared/ui';
import { RunDialog } from './connectors';
import { apiKeyFormSchema, apiKeyState, isKeyScopeAllowed, newSigningSecret, readErrors, readWebhook, splitCidrs, WEBHOOK_EVENTS, webhookFormSchema, type ApiKeyForm, type KeyState, type WebhookForm } from './model';

// ---------------------------------------------------------------------------------------------------
// Reveal-once secret
// ---------------------------------------------------------------------------------------------------
/** Shows a secret exactly once; Done stays disabled until the user confirms they stored it. Warns on unload. */
export function SecretReveal({ secret, title, hint, onDone }: { secret: string; title: string; hint: string; onDone: () => void }) {
  const t = useTranslations('apiKeys');
  const [stored, setStored] = useState(false);
  useEffect(() => {
    if (stored) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [stored]);
  return (
    <Section title={title} description={hint} testId="secret-reveal" icon={<ShieldCheck />}>
      <Notice tone="warning" className="mb-3">{t('onceWarning')}</Notice>
      <div className="flex flex-wrap items-center gap-2">
        <code className="tabular min-w-0 flex-1 break-all rounded-md bg-surface-2 p-3 text-sm" data-testid="secret" dir="ltr">{secret}</code>
        <Button variant="secondary" onClick={() => void Promise.resolve(copyText(secret)).then(() => toast.success(t('copied')))} data-testid="copy-secret"><Copy aria-hidden />{t('copy')}</Button>
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm">
        <Checkbox checked={stored} onCheckedChange={(v) => setStored(v === true)} data-testid="secret-stored" />
        {t('storedConfirm')}
      </label>
      <Button className="mt-3" disabled={!stored} onClick={onDone} data-testid="secret-done">{t('done')}</Button>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------------------------------
interface KeyRow { id: string; name: string; prefix: string; state: KeyState; scopes: string[]; cidrs: string[]; lastUsed: string | null; ip: string; expires: string | null; created: string | null }

export function ApiKeys() {
  const t = useTranslations('apiKeys');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('api_keys:manage');
  const q = useApiKeys();
  const rows = useMemo<KeyRow[]>(() => (q.data ?? []).map((k) => ({ id: k.id ?? '', name: k.name ?? '', prefix: k.prefix ?? '', state: apiKeyState(k), scopes: k.scopes ?? [], cidrs: k.allowed_cidrs ?? [], lastUsed: k.last_used_at ?? null, ip: k.last_used_ip ?? '', expires: k.expires_at ?? null, created: k.created_at ?? null })), [q.data]);
  const revoke = useMutation({
    mutationFn: (r: KeyRow) => post('/api-keys/{id}/revoke', { params: { id: r.id } }),
    onMutate: async (r) => {
      await qc.cancelQueries({ queryKey: ['api-keys'] });
      const prev = qc.getQueryData(['api-keys']);
      qc.setQueryData<{ items: ApiKey[] }>(['api-keys'], (d) => (d ? { ...d, items: d.items.map((k) => (k.id === r.id ? { ...k, revoked_at: new Date().toISOString() } : k)) } : d));
      return { prev };
    },
    onSuccess: (_x, r) => toast.success(t('revoked', { name: r.name })),
    onError: (e, _r, ctx) => { if (ctx?.prev) qc.setQueryData(['api-keys'], ctx.prev); toast.error(errMsg(e)); },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['api-keys'] }),
  });
  const h = useMemo(() => gridColumnHelper<KeyRow>(), []);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => <span className="grid"><span className="font-medium">{c.getValue()}</span><code className="text-xs text-muted-foreground" dir="ltr">{c.row.original.prefix}…</code></span> }),
    h.accessor('state', { id: 'state', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue()} label={t(`state.${c.getValue()}`)} size="sm" /> }),
    h.accessor((r) => r.scopes.join(' '), { id: 'scopes', cell: (c) => <span className="flex flex-wrap gap-1">{c.row.original.scopes.map((s) => <Badge key={s} tone="outline" size="sm"><span dir="ltr">{s}</span></Badge>)}</span> }),
    h.accessor('lastUsed', { id: 'lastUsed', cell: (c) => (c.getValue() ? <span className="grid text-xs"><Time value={c.getValue()} mode="relative" /><span className="text-faint" dir="ltr">{c.row.original.ip}</span></span> : <span className="text-xs text-faint">{tc('never')}</span>) }),
    h.accessor((r) => r.cidrs.join(' '), { id: 'cidrs', cell: (c) => (c.row.original.cidrs.length ? <span className="text-xs" dir="ltr">{c.row.original.cidrs.join(', ')}</span> : <span className="text-xs text-faint">{t('anyIp')}</span>) }),
    h.accessor('expires', { id: 'expires', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="date" className={`text-xs ${c.row.original.state === 'expiring' ? 'text-warning' : ''}`} /> : <span className="text-xs">{t('noExpiry')}</span>) }),
    h.display({ id: 'actions', cell: (c) => (access.allowed && c.row.original.state !== 'revoked' ? (
      <ConfirmDialog
        trigger={<Button size="xs" variant="ghost" aria-label={t('revokeNamed', { name: c.row.original.name })} data-testid="revoke-key"><Ban aria-hidden />{t('revoke')}</Button>}
        title={t('revokeTitle', { name: c.row.original.name })}
        description={t('revokeDesc')}
        confirmLabel={t('revoke')}
        confirmText={c.row.original.name}
        onConfirm={() => revoke.mutateAsync(c.row.original)}
      />
    ) : null) }),
  ], [h, t, tc, access.allowed, revoke]);
  const info: Record<string, GridColumnInfo<KeyRow>> = { name: { label: tc('name'), pinned: true, csv: (r) => `${r.name} (${r.prefix})` }, state: { label: tc('status') }, scopes: { label: t('scopes') }, lastUsed: { label: t('lastUsed'), csv: (r) => `${r.lastUsed ?? ''} ${r.ip}`.trim() }, cidrs: { label: t('allowedIps') }, expires: { label: t('expires'), align: 'end' }, actions: { label: tc('actions'), align: 'end', csv: () => '' } };
  const states: KeyState[] = ['active', 'expiring', 'expired', 'revoked'];
  const donut = states.map((s, i) => ({ key: s, label: t(`state.${s}`), value: rows.filter((r) => r.state === s).length, color: ['var(--success)', 'var(--chart-high)', 'var(--chart-grid)', 'var(--chart-5)'][i]! }));
  const expiring = rows.filter((r) => r.state === 'expiring');
  const now = useNowMs();
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={access.allowed ? <LinkButton href="/api-keys/new" variant="primary" data-testid="new-api-key"><Plus aria-hidden />{t('new')}</LinkButton> : undefined} />
      <AccessBanner reason={access.reason} />
      {expiring.length ? <Notice tone="warning" className="mb-4">{t('expiringSoon', { count: expiring.length, names: expiring.map((r) => r.name).join(', ') })}</Notice> : null}
      <div className="mb-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="grid grid-cols-2 gap-3 self-start">
          <Stat label={t('kpi.active')} value={rows.filter((r) => r.state === 'active' || r.state === 'expiring').length} icon={<KeyRound />} loading={q.isPending} />
          <Stat label={t('kpi.used24')} value={rows.filter((r) => r.lastUsed && now - Date.parse(r.lastUsed) < 86_400_000).length} loading={q.isPending} />
          <Stat label={t('kpi.unrestricted')} value={rows.filter((r) => r.state !== 'revoked' && !r.cidrs.length).length} hint={t('kpi.unrestrictedHint')} loading={q.isPending} emphasis={rows.some((r) => r.state !== 'revoked' && !r.cidrs.length) ? 'warning' : undefined} />
          <Stat label={t('kpi.stale')} value={rows.filter((r) => r.state === 'active' && (!r.lastUsed || now - Date.parse(r.lastUsed) > 30 * 86_400_000)).length} hint={t('kpi.staleHint')} loading={q.isPending} />
        </div>
        <Section title={t('byState')}>
          <div className="flex items-center gap-4">
            <DonutChart data={donut} label={t('byState')} size={112} centerValue={rows.length} centerLabel={t('keys')} loading={q.isPending} />
            <ul className="grid gap-1 text-xs">{donut.map((d) => <li key={d.key} className="flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full" style={{ background: d.color }} />{d.label} <span className="tabular text-muted-foreground">{d.value}</span></li>)}</ul>
          </div>
        </Section>
      </div>
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={t('title')}
        urlKey="keys"
        csvName="api-keys"
        loading={q.isPending}
        error={q.error}
        onRetry={() => void q.refetch()}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        facets={[{ columnId: 'state', label: tc('status'), options: states.map((s) => ({ value: s, label: t(`state.${s}`) })) }]}
      />
    </>
  );
}

/** Gateway permission keys the signed-in user holds (front-end grants expanded through the adapter map). */
function useHeldGatewayKeys() {
  const { permissions } = useMe();
  return useMemo(() => new Set([...permissions].flatMap((p) => GATEWAY_PERMISSION_MAP[p as Permission] ?? [])), [permissions]);
}

export function ApiKeyNew() {
  const t = useTranslations('apiKeys');
  const tc = useTranslations('cfgCommon');
  const fmt = useFormatter();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('api_keys:manage');
  const catalog = usePermissionCatalog();
  const sites = useSiteList();
  const held = useHeldGatewayKeys();
  const [secret, setSecret] = useState<{ key: string; name: string } | null>(null);
  const offered = useMemo(() => {
    const base = catalog.data ? catalog.data.filter((c) => !c.PlatformOnly).map((c) => c.Key) : [...API_KEY_SCOPES];
    return base.filter((k) => isKeyScopeAllowed(k) && held.has(k)).sort();
  }, [catalog.data, held]);
  const groups = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const k of offered) { const g = k.split(':')[0]!; m.set(g, [...(m.get(g) ?? []), k]); }
    return [...m.entries()];
  }, [offered]);
  const form = useForm<ApiKeyForm>({ resolver: zodResolver(apiKeyFormSchema), defaultValues: { name: '', scopes: [], expires_in_days: 90, cidrs: '', site_ids: [] } });
  const create = useMutation({
    mutationFn: (v: ApiKeyForm) => post('/api-keys', { body: { name: v.name.trim(), scopes: v.scopes, expires_in_days: v.expires_in_days, allowed_cidrs: splitCidrs(v.cidrs), site_ids: v.site_ids } }),
    onSuccess: (k, v) => { void qc.invalidateQueries({ queryKey: ['api-keys'] }); setSecret({ key: k.key ?? '', name: v.name.trim() }); },
    onError: (e) => (e instanceof ApiError && e.status === 422 ? toast.error(t('errors.rejected')) : toast.error(errMsg(e))),
  });
  const watched = { scopes: useWatch({ control: form.control, name: 'scopes' }), ttl: useWatch({ control: form.control, name: 'expires_in_days' }), cidrs: useWatch({ control: form.control, name: 'cidrs' }) };
  const now = useNowMs();
  const e = form.formState.errors;
  const err = (m?: string) => (m ? t(`errors.${m}`) : undefined);
  if (secret) return (
    <>
      <PageHeader title={t('createdTitle', { name: secret.name })} description={t('createdSubtitle')} />
      <SecretReveal secret={secret.key} title={t('yourKey')} hint={t('yourKeyHint')} onDone={() => router.push('/api-keys')} />
    </>
  );
  return (
    <>
      <BackLink href="/api-keys" label={t('title')} />
      <PageHeader title={t('newTitle')} description={t('newSubtitle')} />
      <AccessBanner reason={access.reason} />
      <form noValidate onSubmit={form.handleSubmit((v) => create.mutate(v))} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid gap-4">
          <Section title={t('details')}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={tc('name')} hint={t('nameHint')} error={err(e.name?.message)}>{(p) => <Input {...p} {...form.register('name')} placeholder={t('namePlaceholder')} data-testid="key-name" />}</Field>
              <Field label={t('ttl')} hint={t('ttlHint')} error={err(e.expires_in_days?.message)}>{(p) => <Input {...p} type="number" min={1} max={366} {...form.register('expires_in_days', { valueAsNumber: true })} trailing={t('days')} data-testid="key-ttl" />}</Field>
            </div>
          </Section>
          <Section title={t('scopes')} description={t('scopesHint')}>
            <Controller control={form.control} name="scopes" render={({ field }) => (
              <fieldset className="grid gap-3" aria-describedby={e.scopes ? 'scopes-err' : undefined} data-testid="key-scopes">
                <legend className="sr-only">{t('scopes')}</legend>
                {groups.map(([g, keys]) => (
                  <div key={g} className="grid gap-1.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t.has(`groups.${g}`) ? t(`groups.${g}`) : g}</p>
                    <div className="flex flex-wrap gap-2">
                      {keys.map((k) => (
                        <label key={k} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs has-[[data-state=checked]]:border-brand">
                          <Checkbox checked={field.value.includes(k)} onCheckedChange={(v) => field.onChange(v === true ? [...field.value, k] : field.value.filter((x) => x !== k))} aria-label={k} />
                          <span dir="ltr">{k}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
                {!groups.length ? <p className="text-sm text-muted-foreground">{t('noScopes')}</p> : null}
                {e.scopes ? <p id="scopes-err" role="alert" className="text-xs text-destructive">{err(e.scopes.message)}</p> : null}
              </fieldset>
            )} />
          </Section>
          <Section title={t('restrict')} description={t('restrictHint')}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('allowedIps')} hint={t('cidrHint')} error={err(e.cidrs?.message)}>{(p) => <Textarea {...p} {...form.register('cidrs')} rows={3} dir="ltr" placeholder="203.0.113.0/28" data-testid="key-cidrs" />}</Field>
              <Controller control={form.control} name="site_ids" render={({ field }) => (
                <fieldset className="grid content-start gap-1.5">
                  <legend className="mb-1 text-[13px] font-medium">{t('sites')}</legend>
                  <p className="text-xs text-faint">{t('sitesHint')}</p>
                  {(sites.data ?? []).map((s) => (
                    <label key={s.id} className="flex items-center gap-2 text-sm"><Checkbox checked={field.value.includes(s.id!)} onCheckedChange={(v) => field.onChange(v === true ? [...field.value, s.id!] : field.value.filter((x) => x !== s.id))} />{s.name}</label>
                  ))}
                </fieldset>
              )} />
            </div>
          </Section>
        </div>
        <aside className="grid content-start gap-4">
          <Section title={t('summary')}>
            <KeyValues items={[
              { label: t('scopes'), value: String(watched.scopes.length) },
              { label: t('expires'), value: Number.isFinite(watched.ttl) ? fmt.dateTime(new Date(now + (watched.ttl || 0) * 86_400_000), { day: 'numeric', month: 'short', year: 'numeric' }) : '—' },
              { label: t('allowedIps'), value: splitCidrs(watched.cidrs).length ? String(splitCidrs(watched.cidrs).length) : t('anyIp') },
            ]} />
          </Section>
          <Button type="submit" loading={create.isPending} disabled={!access.allowed} data-testid="key-create"><KeyRound aria-hidden />{t('create')}</Button>
        </aside>
      </form>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------------------------------
interface HookRow { id: string; name: string; url: string; events: string[]; status: string; lastOk: string | null; error: string; deliveries: number; failed: number }

export function Webhooks() {
  const t = useTranslations('webhooks');
  const tc = useTranslations('cfgCommon');
  const router = useRouter();
  const access = useWriteAccess('integrations:write');
  const q = useIntegrations('webhook');
  const runs = useIntegrationRuns({ limit: 200 });
  const [creating, setCreating] = useState(false);
  const rows = useMemo<HookRow[]>(() => (q.data ?? []).map((i) => {
    const mine = (runs.data ?? []).filter((r) => r.integration_id === i.id);
    const w = readWebhook(i);
    return { id: i.id ?? '', name: i.name ?? '', url: w.url, events: w.events, status: i.status ?? 'active', lastOk: i.last_success_at ?? null, error: i.last_error ?? '', deliveries: mine.length, failed: mine.filter((r) => r.status === 'failed').length };
  }), [q.data, runs.data]);
  const h = useMemo(() => gridColumnHelper<HookRow>(), []);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => <span className="grid min-w-0"><span className="font-medium">{c.getValue()}</span><span className="truncate text-xs text-muted-foreground" dir="ltr">{c.row.original.url}</span></span> }),
    h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.row.original.error && c.getValue() === 'active' ? 'failed' : c.getValue()} label={c.row.original.error && c.getValue() === 'active' ? t('failing') : t(`status.${c.getValue()}`)} size="sm" /> }),
    h.accessor((r) => r.events.join(' '), { id: 'events', cell: (c) => <span className="flex flex-wrap gap-1">{c.row.original.events.map((e) => <Badge key={e} tone="outline" size="sm">{t(`events.${e.replace('.', '_')}`)}</Badge>)}</span> }),
    h.accessor('deliveries', { id: 'deliveries', cell: (c) => <span className="tabular">{c.getValue()}{c.row.original.failed ? <span className="text-destructive"> · {t('failedN', { n: c.row.original.failed })}</span> : null}</span> }),
    h.accessor('lastOk', { id: 'lastOk', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="relative" className="text-xs" /> : <span className="text-xs text-faint">{tc('never')}</span>) }),
  ], [h, t, tc]);
  const info: Record<string, GridColumnInfo<HookRow>> = { name: { label: tc('name'), pinned: true, csv: (r) => `${r.name} ${r.url}` }, status: { label: tc('status') }, events: { label: t('eventsCol') }, deliveries: { label: t('deliveries'), align: 'end' }, lastOk: { label: t('lastOk'), align: 'end' } };
  const total = rows.reduce((a, r) => a + r.deliveries, 0);
  const failed = rows.reduce((a, r) => a + r.failed, 0);
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={access.allowed ? <Button onClick={() => setCreating(true)} data-testid="new-webhook"><Plus aria-hidden />{t('new')}</Button> : undefined} />
      <AccessBanner reason={access.reason} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.endpoints')} value={rows.length} icon={<Webhook />} loading={q.isPending} />
        <Stat label={t('kpi.deliveries')} value={total} loading={runs.isPending} />
        <Stat label={t('kpi.successRate')} value={total ? `${Math.round(((total - failed) / total) * 100)}%` : '—'} loading={runs.isPending} emphasis={total && failed / total > 0.05 ? 'warning' : 'good'} />
        <Stat label={t('kpi.failing')} value={rows.filter((r) => r.error).length} loading={q.isPending} emphasis={rows.some((r) => r.error) ? 'danger' : undefined} />
      </div>
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={t('title')}
        urlKey="hooks"
        csvName="webhooks"
        loading={q.isPending}
        error={q.error}
        onRetry={() => void q.refetch()}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        onRowClick={(r) => router.push(`/webhooks/${r.id}`)}
        facets={[{ columnId: 'status', label: tc('status'), options: ['active', 'paused', 'disabled'].map((s) => ({ value: s, label: t(`status.${s}`) })) }]}
      />
      {creating ? <NewWebhookDialog onClose={() => setCreating(false)} /> : null}
    </>
  );
}

function EventPicker({ value, onChange, disabled, error }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean; error?: string | undefined }) {
  const t = useTranslations('webhooks');
  return (
    <fieldset className="grid gap-2" data-testid="webhook-events">
      <legend className="mb-1 text-[13px] font-medium">{t('eventsCol')}</legend>
      {WEBHOOK_EVENTS.map((ev) => (
        <label key={ev} className="flex items-start gap-2 text-sm">
          <Checkbox checked={value.includes(ev)} disabled={disabled} onCheckedChange={(v) => onChange(v === true ? [...value, ev] : value.filter((x) => x !== ev))} className="mt-0.5" />
          <span><span className="block">{t(`events.${ev.replace('.', '_')}`)}</span><code className="text-xs text-faint" dir="ltr">{ev}</code></span>
        </label>
      ))}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </fieldset>
  );
}

function NewWebhookDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('webhooks');
  const tc = useTranslations('cfgCommon');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [secret, setSecret] = useState<{ id: string; secret: string } | null>(null);
  const form = useForm<WebhookForm>({ resolver: zodResolver(webhookFormSchema), defaultValues: { name: '', url: 'https://', events: ['alert.raised'] } });
  const create = useMutation({
    mutationFn: (v: WebhookForm) => {
      const s = newSigningSecret();
      return post('/integrations', { body: { kind: 'webhook', provider: 'https', name: v.name.trim(), status: 'active', config: { url: v.url.trim(), events: v.events } as unknown as Record<string, never>, credentials: { webhook_secret: s } } }).then((it) => ({ it, s }));
    },
    onSuccess: ({ it, s }) => { void qc.invalidateQueries({ queryKey: ['integrations'] }); setSecret({ id: it.id ?? '', secret: s }); },
    onError: (e) => (e instanceof ApiError && e.status === 422 ? form.setError('url', { message: 'https' }) : toast.error(errMsg(e))),
  });
  const e = form.formState.errors;
  const err = (m?: string) => (m ? t(`errors.${m}`) : undefined);
  return (
    <Dialog open onOpenChange={(o) => !o && !secret && onClose()}>
      <DialogContent size="md" hideClose={Boolean(secret)}>
        <DialogHeader title={t('new')} description={t('newHint')} />
        {secret ? (
          <SecretReveal secret={secret.secret} title={t('signingSecret')} hint={t('signingHint')} onDone={() => router.push(`/webhooks/${secret.id}`)} />
        ) : (
          <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
            <Field label={tc('name')} error={err(e.name?.message)}>{(p) => <Input {...p} {...form.register('name')} placeholder={t('namePlaceholder')} data-testid="webhook-name" />}</Field>
            <Field label={t('url')} hint={t('urlHint')} error={err(e.url?.message)}>{(p) => <Input {...p} {...form.register('url')} dir="ltr" inputMode="url" data-testid="webhook-url" />}</Field>
            <Controller control={form.control} name="events" render={({ field }) => <EventPicker value={field.value} onChange={field.onChange} error={err(e.events?.message)} />} />
            <DialogFooter><Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button><Button type="submit" loading={create.isPending} data-testid="webhook-create">{tc('create')}</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

const HOOK_TABS = ['settings', 'deliveries'] as const;

export function WebhookDetail({ id }: { id: string }) {
  const q = useIntegration(id);
  useCrumb(q.data?.name ?? null);
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <WebhookView key={q.data.updated_at ?? ''} it={q.data} reload={() => void q.refetch()} />;
}

function WebhookView({ it, reload }: { it: Integration; reload: () => void }) {
  const t = useTranslations('webhooks');
  const tc = useTranslations('cfgCommon');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('integrations:write');
  const [tab, setTab] = useUrlTab(HOOK_TABS, 'settings');
  const initial = readWebhook(it);
  const [url, setUrl] = useState(initial.url);
  const [events, setEvents] = useState<string[]>(initial.events);
  const [active, setActive] = useState(it.status === 'active');
  const [conflict, setConflict] = useState(false);
  const [rotated, setRotated] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; code?: number | null; ms?: number | null; error?: string | null } | 'unavailable' | null>(null);
  const parsed = webhookFormSchema.safeParse({ name: it.name ?? 'x', url, events });
  const issues = parsed.success ? {} : Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message]));
  const dirty = url !== initial.url || JSON.stringify(events) !== JSON.stringify(initial.events) || active !== (it.status === 'active');
  const runs = useIntegrationRuns({ integration_id: it.id ?? '', limit: 100 });
  const [open, setOpen] = useState<IntegrationRun | null>(null);
  const save = useMutation({
    mutationFn: () => patch('/integrations/{id}', { params: { id: it.id! }, headers: ifMatch(it.updated_at), body: { status: active ? 'active' : 'paused', config: { ...(it.config as Record<string, unknown>), url: url.trim(), events } as unknown as Record<string, never> } }),
    onSuccess: () => { toast.success(t('saved')); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const test = useMutation({
    mutationFn: () => post('/integrations/{id}/test', { params: { id: it.id! } }),
    onSuccess: (r) => setTestResult({ ok: r.ok, code: r.status_code ?? null, ms: r.latency_ms ?? null, error: r.error ?? null }),
    onError: (e) => (isNotImplemented(e) ? setTestResult('unavailable') : toast.error(errMsg(e))),
  });
  const rotate = useMutation({
    mutationFn: () => { const s = newSigningSecret(); return patch('/integrations/{id}', { params: { id: it.id! }, headers: ifMatch(it.updated_at), body: { credentials: { webhook_secret: s } } }).then(() => s); },
    onSuccess: (s) => { setRotated(s); },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const remove = useMutation({
    mutationFn: () => del('/integrations/{id}', { params: { id: it.id! } }),
    onSuccess: () => { toast.success(t('deleted', { name: it.name ?? '' })); void qc.invalidateQueries({ queryKey: ['integrations'] }); router.push('/webhooks'); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const runRows = useMemo(() => runs.data ?? [], [runs.data]);
  const chart = useMemo(() => {
    const byHour = new Map<string, { label: string; ok: number; failed: number }>();
    for (const r of [...runRows].sort((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? ''))) {
      const d = Date.parse(r.started_at ?? ''); if (Number.isNaN(d)) continue;
      const label = new Intl.DateTimeFormat(locale === 'ta' ? 'ta-IN' : 'en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(d);
      const b = byHour.get(label) ?? { label, ok: 0, failed: 0 };
      if (r.status === 'failed') b.failed++; else b.ok++;
      byHour.set(label, b);
    }
    return [...byHour.values()].slice(-14);
  }, [runRows, locale]);
  if (rotated) return (
    <>
      <PageHeader title={t('rotatedTitle', { name: it.name ?? '' })} description={t('rotatedSubtitle')} />
      <SecretReveal secret={rotated} title={t('signingSecret')} hint={t('signingHint')} onDone={() => { setRotated(null); reload(); }} />
    </>
  );
  return (
    <>
      <BackLink href="/webhooks" label={t('title')} />
      <PageHeader title={it.name ?? ''} description={initial.url} actions={access.allowed ? <Button size="sm" variant="secondary" onClick={() => test.mutate()} loading={test.isPending} data-testid="webhook-test"><Send aria-hidden />{t('sendTest')}</Button> : undefined} />
      <AccessBanner reason={access.reason} />
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); reload(); }} /> : null}
      {it.last_error ? <Notice tone="danger" className="mb-4">{t('lastError', { error: it.last_error })}</Notice> : null}
      {testResult ? (
        <div className="mb-4" data-testid="webhook-test-result">
          {testResult === 'unavailable' ? <Notice tone="info">{t('testUnavailable')}</Notice> : testResult.ok ? <Notice tone="success">{t('testOk', { code: testResult.code ?? 200, ms: testResult.ms ?? 0 })}</Notice> : <Notice tone="danger">{t('testFailed', { code: String(testResult.code ?? '—'), error: testResult.error ?? '' })}</Notice>}
        </div>
      ) : null}
      <Tabs value={tab} onValueChange={(v) => setTab(v as (typeof HOOK_TABS)[number])}>
        <TabsList aria-label={it.name ?? ''}>
          <TabsTrigger value="settings">{t('tabs.settings')}</TabsTrigger>
          <TabsTrigger value="deliveries">{t('tabs.deliveries')}</TabsTrigger>
        </TabsList>
        <TabsContent value="settings" className="grid gap-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Section title={t('endpoint')}>
              <div className="grid gap-4">
                <Field label={t('url')} hint={t('urlHint')} error={issues.url ? t(`errors.${issues.url}`) : undefined}>{(p) => <Input {...p} value={url} onChange={(e) => setUrl(e.target.value)} disabled={!access.allowed} dir="ltr" inputMode="url" data-testid="webhook-url" />}</Field>
                <label className="flex items-center gap-3 text-sm"><Switch checked={active} onCheckedChange={setActive} disabled={!access.allowed} aria-label={t('activeLabel')} />{t('activeLabel')}</label>
              </div>
            </Section>
            <Section title={t('eventsCol')}><EventPicker value={events} onChange={setEvents} disabled={!access.allowed} error={issues.events ? t(`errors.${issues.events}`) : undefined} /></Section>
          </div>
          <SaveBar dirty={dirty} saving={save.isPending} disabled={!access.allowed || !parsed.success} onReset={() => { setUrl(initial.url); setEvents(initial.events); setActive(it.status === 'active'); }} onSave={() => save.mutate()} />
          <Section title={t('signingSecret')} description={t('signingDesc')}>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm">{it.has_credentials ? t('secretSet') : t('secretNone')}</span>
              <ConfirmDialog trigger={<Button size="sm" variant="secondary" disabled={!access.allowed} data-testid="rotate-secret"><RefreshCw aria-hidden />{t('rotate')}</Button>} title={t('rotateTitle')} description={t('rotateDesc')} confirmLabel={t('rotate')} confirmText="ROTATE" tone="danger" onConfirm={() => rotate.mutateAsync().then(() => undefined)} />
            </div>
          </Section>
          <Section title={t('danger')} description={t('deleteHint')}>
            <ConfirmDialog trigger={<Button variant="secondary" className="text-destructive" disabled={!access.allowed} data-testid="webhook-delete"><Trash2 aria-hidden />{t('delete')}</Button>} title={t('deleteTitle', { name: it.name ?? '' })} description={t('deleteDesc')} confirmLabel={tc('delete')} confirmText={it.name ?? 'DELETE'} onConfirm={() => remove.mutateAsync()} />
          </Section>
        </TabsContent>
        <TabsContent value="deliveries" className="grid gap-4">
          <Section title={t('deliveryChart')}>
            <StackedBarChart data={chart} label={t('deliveryChart')} height={160} loading={runs.isPending} emptyText={t('noDeliveries')} series={[{ key: 'ok', label: t('delivered'), color: 'var(--success)' }, { key: 'failed', label: t('failedLabel'), color: 'var(--chart-critical)' }]} />
          </Section>
          <DeliveryLog runs={runRows} loading={runs.isPending} error={runs.error} onRetry={() => void runs.refetch()} onOpen={setOpen} />
        </TabsContent>
      </Tabs>
      {open ? <RunDialog run={open} redeliver onClose={() => setOpen(null)} /> : null}
    </>
  );
}

interface DeliveryRow { id: string; at: string | null; status: string; trigger: string; error: string; run: IntegrationRun }

function DeliveryLog({ runs, loading, error, onRetry, onOpen }: { runs: IntegrationRun[]; loading: boolean; error: unknown; onRetry: () => void; onOpen: (r: IntegrationRun) => void }) {
  const t = useTranslations('webhooks');
  const tc = useTranslations('cfgCommon');
  const rows = useMemo<DeliveryRow[]>(() => runs.map((r) => ({ id: r.id ?? '', at: r.started_at ?? null, status: r.status ?? '', trigger: r.retry_of ? 'redelivery' : r.trigger ?? '', error: readErrors(r.errors)[0]?.error ?? '', run: r })), [runs]);
  const h = useMemo(() => gridColumnHelper<DeliveryRow>(), []);
  const columns = useMemo(() => [
    h.accessor('at', { id: 'at', cell: (c) => <Time value={c.getValue()} className="text-xs" /> }),
    h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue() === 'succeeded' ? 'delivered' : c.getValue()} label={c.getValue() === 'succeeded' ? t('delivered') : c.getValue() === 'failed' ? t('failedLabel') : c.getValue()} size="sm" /> }),
    h.accessor('trigger', { id: 'trigger', cell: (c) => <span className="text-xs">{c.getValue() === 'redelivery' ? t('redelivery') : t('automatic')}</span> }),
    h.accessor('error', { id: 'error', cell: (c) => (c.getValue() ? <span className="line-clamp-1 text-xs text-destructive">{c.getValue()}</span> : <span className="text-xs text-faint">—</span>) }),
  ], [h, t]);
  const info: Record<string, GridColumnInfo<DeliveryRow>> = { at: { label: t('sentAt'), pinned: true }, status: { label: tc('status') }, trigger: { label: t('kind') }, error: { label: t('response') } };
  return (
    <DataGrid
      data={rows}
      columns={columns}
      info={info}
      getRowId={(r) => r.id}
      label={t('deliveryLog')}
      urlKey="dl"
      csvName="webhook-deliveries"
      loading={loading}
      error={error}
      onRetry={onRetry}
      emptyTitle={t('noDeliveries')}
      emptyDescription={t('noDeliveriesHint')}
      onRowClick={(r) => onOpen(r.run)}
      facets={[{ columnId: 'status', label: tc('status'), options: [{ value: 'succeeded', label: t('delivered') }, { value: 'failed', label: t('failedLabel') }] }]}
    />
  );
}


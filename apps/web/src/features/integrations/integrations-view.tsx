'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { toast } from 'sonner';
import { Copy, KeyRound, Plus, RotateCcw, Trash2, Upload, Webhook as WebhookIcon } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { CsvUploadResult, Integration } from '@/lib/api/types';
import { asArray, asRecord, asString, bodyObject } from '@/lib/api/json';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { API_KEY_SCOPES, apiKeySchema, checkCsvFile, ewaySchema, WEBHOOK_EVENTS, webhookSchema } from './schemas';

function SecretOnce({ secret, onDone }: { secret: string; onDone: () => void }) {
  const t = useTranslations('integrations');
  return (
    <div className="grid gap-3">
      <p role="status" className="rounded-md bg-warning-bg p-3 text-sm text-warning">{t('secretOnce')}</p>
      <code className="tabular block break-all rounded bg-surface-2 p-3 text-sm" data-testid="secret">{secret}</code>
      <DialogFooter>
        <Button variant="outline" onClick={() => void navigator.clipboard?.writeText(secret).then(() => toast.success(t('copied')))}>
          <Copy aria-hidden /> {t('copy')}
        </Button>
        <Button onClick={onDone}>{t('stored')}</Button>
      </DialogFooter>
    </div>
  );
}

function CsvUpload() {
  const t = useTranslations('integrations');
  const tv = useTranslations('validation');
  const errMsg = useErrorMessage();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string>();
  const [kind, setKind] = useState('bills');
  const [result, setResult] = useState<CsvUploadResult | null>(null);
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: async (f: File) => {
      // One csv_import integration per dataset; created on first upload (POST /integrations).
      const list = await api.integrations({ kind: 'csv_import' });
      let target = list.items.find((i) => asString(asRecord(i.config).dataset) === kind) ?? (kind === 'bills' ? list.items.find((i) => !asString(asRecord(i.config).dataset)) : undefined);
      if (!target) target = await api.createIntegration({ kind: 'csv_import', name: t(`csvKinds.${kind}`), provider: 'csv', config: bodyObject({ dataset: kind }) });
      return api.uploadIntegrationCsv(target.id ?? '', await f.text());
    },
    onSuccess: (r) => {
      setResult(r);
      void qc.invalidateQueries({ queryKey: ['integrations'] });
      toast.success(t('imported', { n: r.rows_upserted ?? 0 }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{t('erpCsv')}</CardTitle>
          <CardDescription>{t('erpCsvHint')}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          className="grid gap-4 sm:grid-cols-[1fr_2fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            const issue = checkCsvFile(file);
            if (issue) return setError(tv(issue));
            setError(undefined);
            m.mutate(file!);
          }}
        >
          <Field label={t('csvKind')}>
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="bills">{t('csvKinds.bills')}</option>
              <option value="trips">{t('csvKinds.trips')}</option>
              <option value="expected_vehicles">{t('csvKinds.expected_vehicles')}</option>
            </Select>
          </Field>
          <Field label={t('csvFile')} error={error}>
            <Input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="py-1.5" />
          </Field>
          <Button type="submit" loading={m.isPending}><Upload aria-hidden /> {t('upload')}</Button>
        </form>
        {result ? (
          <div className="mt-4 grid gap-2 text-sm" role="status">
            <p>{t('importResult', { accepted: result.rows_upserted ?? 0, rejected: result.rows_rejected ?? 0 })}</p>
            {result.errors?.length ? (
              <ul className="list-disc ps-5 text-destructive">
                {result.errors.slice(0, 10).map((raw, i) => {
                  const er = asRecord(raw);
                  return <li key={i}>{t('rowError', { row: asString(er.row, String(i + 1)), message: asString(er.message ?? er.error) })}</li>;
                })}
              </ul>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ApiKeys() {
  const t = useTranslations('integrations');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: api.apiKeys, select: (p) => p.items });
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  type V = z.infer<typeof apiKeySchema>;
  const form = useForm<V>({ resolver: zodResolver(apiKeySchema), defaultValues: { name: '', scopes: ['event:read'], expires_in_days: '90' } });
  const create = useMutation({
    mutationFn: (v: V) => api.createApiKey({ name: v.name, scopes: [...v.scopes], ...(v.expires_in_days === 'never' ? {} : { expires_in_days: Number(v.expires_in_days) }) }),
    onSuccess: (k) => {
      setSecret(k.key ?? '');
      void qc.invalidateQueries({ queryKey: ['api-keys'] });
      form.reset();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const revoke = useMutation({ mutationFn: api.revokeApiKey, onSuccess: () => void qc.invalidateQueries({ queryKey: ['api-keys'] }) });
  const e = form.formState.errors;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('apiKeys')}</CardTitle>
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setSecret(null); }}>
          <DialogTrigger asChild><Button size="sm"><KeyRound aria-hidden /> {t('newKey')}</Button></DialogTrigger>
          <DialogContent title={t('newKey')} closeLabel={tc('close')}>
            {secret ? (
              <SecretOnce secret={secret} onDone={() => { setOpen(false); setSecret(null); }} />
            ) : (
              <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
                <Field label={t('keyName')} required error={e.name ? tv(e.name.message ?? 'required', { n: 3 }) : undefined}><Input {...form.register('name')} /></Field>
                <Controller
                  control={form.control}
                  name="scopes"
                  render={({ field }) => (
                    <fieldset>
                      <legend className="mb-2 text-sm font-medium">{t('scopes')}</legend>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {API_KEY_SCOPES.map((s) => (
                          <label key={s} className="flex items-center gap-2 font-mono text-xs">
                            <Checkbox checked={field.value.includes(s)} onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, s] : field.value.filter((x) => x !== s))} />
                            {s}
                          </label>
                        ))}
                      </div>
                      {e.scopes ? <p role="alert" className="mt-1 text-xs text-destructive">{tv('scopes')}</p> : null}
                    </fieldset>
                  )}
                />
                <Field label={t('expiry')}>
                  <Select {...form.register('expires_in_days')}>
                    <option value="30">{t('days', { n: 30 })}</option>
                    <option value="90">{t('days', { n: 90 })}</option>
                    <option value="365">{t('days', { n: 365 })}</option>
                    <option value="never">{t('never')}</option>
                  </Select>
                </Field>
                <DialogFooter><Button type="submit" loading={create.isPending}>{tc('create')}</Button></DialogFooter>
              </form>
            )}
          </DialogContent>
        </Dialog>
      </CardHeader>
      <CardContent>
        <QueryView query={keys} rows={2} empty={<EmptyState title={t('noKeys')} />}>
          {(list) => (
            <Table label={t('apiKeys')}>
              <THead><TR><TH>{t('keyName')}</TH><TH>{t('prefix')}</TH><TH>{t('scopes')}</TH><TH>{t('lastUsed')}</TH><TH>{t('expires')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
              <TBody>
                {list.map((k) => (
                  <TR key={k.id}>
                    <TD className="font-medium">{k.name}</TD>
                    <TD className="font-mono text-xs">{k.prefix}…</TD>
                    <TD className="font-mono text-xs">{(k.scopes ?? []).join(', ')}</TD>
                    <TD><Time value={k.last_used_at ?? null} mode="relative" /></TD>
                    <TD>{k.revoked_at ? <Badge tone="danger">{t('revoked')}</Badge> : k.expires_at ? <Time value={k.expires_at} mode="date" /> : t('never')}</TD>
                    <TD className="text-end">
                      {!k.revoked_at ? (
                        <ConfirmDialog
                          trigger={<Button size="sm" variant="ghost" aria-label={t('revokeKey', { name: k.name ?? '' })}><Trash2 aria-hidden /></Button>}
                          title={t('revokeTitle', { name: k.name ?? '' })}
                          description={t('revokeDescription')}
                          confirmLabel={t('revoke')}
                          destructive
                          onConfirm={() => revoke.mutateAsync(k.id ?? '')}
                        />
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </QueryView>
      </CardContent>
    </Card>
  );
}

function Webhooks() {
  const t = useTranslations('integrations');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  // Outbound webhooks are integrations of kind "webhook" (config {url, events}; HMAC secret stored as credentials).
  const hooks = useQuery({ queryKey: ['integrations', 'webhook'], queryFn: () => api.integrations({ kind: 'webhook' }), select: (p) => p.items });
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  type V = z.infer<typeof webhookSchema>;
  const form = useForm<V>({ resolver: zodResolver(webhookSchema), defaultValues: { url: '', events: ['alert.raised'] } });
  const create = useMutation({
    mutationFn: async (v: V) => {
      const secretValue = `whsec_${Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
      await api.createIntegration({ kind: 'webhook', name: new URL(v.url).hostname, provider: 'https', config: bodyObject({ url: v.url, events: v.events }), credentials: { webhook_secret: secretValue } });
      return secretValue;
    },
    onSuccess: (sec) => { setSecret(sec); void qc.invalidateQueries({ queryKey: ['integrations'] }); form.reset(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const del = useMutation({ mutationFn: (id: string) => api.deleteIntegration(id), onSuccess: () => void qc.invalidateQueries({ queryKey: ['integrations'] }) });
  const e = form.formState.errors;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('webhooks')}</CardTitle>
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setSecret(null); }}>
          <DialogTrigger asChild><Button size="sm"><Plus aria-hidden /> {t('newWebhook')}</Button></DialogTrigger>
          <DialogContent title={t('newWebhook')} description={t('webhookHint')} closeLabel={tc('close')}>
            {secret ? (
              <SecretOnce secret={secret} onDone={() => { setOpen(false); setSecret(null); }} />
            ) : (
              <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
                <Field label={t('url')} required error={e.url ? tv(e.url.message ?? 'url') : undefined}><Input type="url" {...form.register('url')} placeholder="https://erp.example.in/hooks/watchman" /></Field>
                <Controller
                  control={form.control}
                  name="events"
                  render={({ field }) => (
                    <fieldset>
                      <legend className="mb-2 text-sm font-medium">{t('events')}</legend>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {WEBHOOK_EVENTS.map((s) => (
                          <label key={s} className="flex items-center gap-2 font-mono text-xs">
                            <Checkbox checked={field.value.includes(s)} onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, s] : field.value.filter((x) => x !== s))} />
                            {s}
                          </label>
                        ))}
                      </div>
                      {e.events ? <p role="alert" className="mt-1 text-xs text-destructive">{tv('events')}</p> : null}
                    </fieldset>
                  )}
                />
                <DialogFooter><Button type="submit" loading={create.isPending}>{tc('create')}</Button></DialogFooter>
              </form>
            )}
          </DialogContent>
        </Dialog>
      </CardHeader>
      <CardContent>
        <QueryView query={hooks} rows={2} empty={<EmptyState title={t('noWebhooks')} icon={<WebhookIcon />} />}>
          {(list) => (
            <ul className="grid gap-2">
              {list.map((w) => {
                const cfg = asRecord(w.config);
                return (
                <li key={w.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{asString(cfg.url)}</span>
                  <span className="text-xs text-muted-foreground">{asArray(cfg.events).map((x) => asString(x)).join(', ')}</span>
                  {w.last_error ? <Badge tone="danger">{t('status.error')}</Badge> : w.last_success_at ? <Badge tone="success">{t('status.connected')}</Badge> : null}
                  <ConfirmDialog
                    trigger={<Button size="sm" variant="ghost" aria-label={t('deleteWebhook')}><Trash2 aria-hidden /></Button>}
                    title={t('deleteWebhook')}
                    confirmLabel={tc('delete')}
                    destructive
                    onConfirm={() => del.mutateAsync(w.id ?? '')}
                  />
                </li>
                );
              })}
            </ul>
          )}
        </QueryView>
      </CardContent>
    </Card>
  );
}

function EwayBill() {
  const t = useTranslations('integrations');
  const tv = useTranslations('validation');
  const tc = useTranslations('common');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  type V = z.infer<typeof ewaySchema>;
  const existing = useQuery({ queryKey: ['integrations', 'eway_bill'], queryFn: () => api.integrations({ kind: 'eway_bill' }), select: (p) => p.items[0] as Integration | undefined });
  const form = useForm<V>({
    resolver: zodResolver(ewaySchema),
    defaultValues: { gstin: '', provider: 'gsp_partner', enabled: true },
    values: existing.data ? { gstin: asString(asRecord(existing.data.config).gstin), provider: asString(asRecord(existing.data.config).provider) === 'nic_direct' ? 'nic_direct' : 'gsp_partner', enabled: existing.data.status === 'active' } : undefined,
  });
  const m = useMutation({
    mutationFn: (v: V) => {
      const body = { config: bodyObject({ gstin: v.gstin, provider: v.provider }), status: v.enabled ? ('active' as const) : ('disabled' as const) };
      return existing.data?.id ? api.updateIntegration(existing.data.id, body) : api.createIntegration({ ...body, kind: 'eway_bill', name: t('ewayBill'), provider: v.provider });
    },
    onSuccess: () => { toast.success(t('ewaySaved')); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Card>
      <CardHeader><div><CardTitle>{t('ewayBill')}</CardTitle><CardDescription>{t('ewayHint')}</CardDescription></div></CardHeader>
      <CardContent>
        <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={t('gstin')} required error={form.formState.errors.gstin ? tv('gstin') : undefined}><Input {...form.register('gstin')} autoCapitalize="characters" placeholder="33ABCDE1234F1Z5" /></Field>
          <Field label={t('provider')}>
            <Select {...form.register('provider')}>
              <option value="gsp_partner">{t('providers.gsp_partner')}</option>
              <option value="nic_direct">{t('providers.nic_direct')}</option>
            </Select>
          </Field>
          <div className="flex items-center gap-3">
            <Controller control={form.control} name="enabled" render={({ field }) => <Switch id="eway-en" checked={field.value} onCheckedChange={field.onChange} />} />
            <Label htmlFor="eway-en">{t('ewayEnabled')}</Label>
          </div>
          <div className="sm:text-end"><Button type="submit" loading={m.isPending}>{tc('save')}</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

const RUN_TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral' | 'info'> = { succeeded: 'success', partial: 'warning', failed: 'danger', cancelled: 'neutral', queued: 'info', running: 'info' };

/** Delivery history of ERP imports (CSV uploads, signed webhook pushes) with retry of failed runs. */
/** This panel lists ERP imports only; webhook deliveries and device connectors have their own history in v2. */
const ERP_IMPORT_KINDS = ['csv_import', 'jewellery_erp', 'logistics_erp', 'tally'];
function DeliveryHistory({ canRetry }: { canRetry: boolean }) {
  const t = useTranslations('integrations');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [status, setStatus] = useState('');
  const runs = useQuery({ queryKey: ['integration-runs', status], queryFn: () => api.integrationRuns({ limit: 100, ...(status ? { status } : {}) }), select: (p) => p.items, refetchInterval: 30_000 });
  const integrations = useQuery({ queryKey: ['integrations'], queryFn: () => api.integrations(), select: (p) => new Map(p.items.filter((i) => ERP_IMPORT_KINDS.includes(i.kind ?? '')).map((i) => [i.id ?? '', i.name ?? ''])) });
  const retry = useMutation({
    mutationFn: (id: string) => api.retryIntegrationRun(id),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['integration-runs'] });
      toast.success(t('retried', { ok: r.rows_upserted ?? 0, bad: r.rows_rejected ?? 0 }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>{t('deliveries')}</CardTitle><CardDescription>{t('deliveriesHint')}</CardDescription></div>
        <div className="grid gap-1">
          <Label htmlFor="run-status">{t('runStatus')}</Label>
          <Select id="run-status" value={status} onChange={(e) => setStatus(e.target.value)} className="h-9">
            <option value="">{t('allRuns')}</option>
            {(['succeeded', 'partial', 'failed'] as const).map((x) => <option key={x} value={x}>{t(`runStatuses.${x}`)}</option>)}
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        <QueryView query={runs} rows={3} empty={<EmptyState title={t('noRuns')} />}>
          {(all) => {
            const xs = integrations.data ? all.filter((r) => integrations.data.has(r.integration_id ?? '')) : [];
            return (
            <Table label={t('deliveries')}>
              <THead><TR><TH>{t('when')}</TH><TH>{t('integration')}</TH><TH>{t('trigger')}</TH><TH>{t('runStatus')}</TH><TH className="text-end">{t('rowsOk')}</TH><TH className="text-end">{t('rowsRejected')}</TH><TH><span className="sr-only">{t('retry')}</span></TH></TR></THead>
              <TBody>
                {xs.map((r) => {
                  const st = r.status ?? 'queued';
                  const firstError = asString(asRecord(asArray(r.errors)[0]).error);
                  const retryable = (st === 'failed' || st === 'partial') && Boolean(r.source_file_key);
                  return (
                    <TR key={r.id} data-testid="run-row">
                      <TD><Time value={r.started_at ?? r.created_at ?? null} /></TD>
                      <TD>{integrations.data?.get(r.integration_id ?? '') || '—'}</TD>
                      <TD>{t.has(`triggers.${r.trigger}`) ? t(`triggers.${r.trigger}`) : r.trigger}{r.retry_of ? <span className="block text-xs text-muted-foreground">{t('isRetry')}</span> : null}</TD>
                      <TD><Badge tone={RUN_TONE[st] ?? 'neutral'}>{t.has(`runStatuses.${st}`) ? t(`runStatuses.${st}`) : st}</Badge>{firstError ? <span className="block max-w-64 truncate text-xs text-muted-foreground" title={firstError}>{firstError}</span> : null}</TD>
                      <TD className="tabular text-end">{r.rows_upserted ?? 0}/{r.rows_read ?? 0}</TD>
                      <TD className="tabular text-end">{r.rows_rejected ?? 0}</TD>
                      <TD className="text-end">
                        {canRetry && retryable ? (
                          <Button size="sm" variant="outline" loading={retry.isPending && retry.variables === r.id} onClick={() => retry.mutate(r.id ?? '')} data-testid="run-retry">
                            <RotateCcw aria-hidden /> {t('retry')}
                          </Button>
                        ) : null}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
            );
          }}
        </QueryView>
      </CardContent>
    </Card>
  );
}

export function IntegrationsView() {
  const t = useTranslations('integrations');
  const { can } = useMe();
  const list = useQuery({ queryKey: ['integrations'], queryFn: () => api.integrations(), select: (p) => p.items.filter((i) => i.kind !== 'webhook') });
  const canWrite = can('integrations:write');
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={list} rows={2}>
        {(xs) => (
          <ul className="mb-5 grid gap-3 sm:grid-cols-2">
            {xs.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-2 rounded-lg border bg-surface p-3">
                <div>
                  <p className="font-medium">{i.name}</p>
                  <p className="text-xs text-muted-foreground">{i.last_success_at ? <>{t('lastRun')}: <Time value={i.last_success_at} mode="relative" /></> : t('neverRun')}</p>
                </div>
                <Badge tone={i.last_error ? 'danger' : i.status === 'active' ? 'success' : 'neutral'}>{t(`status.${i.last_error ? 'error' : i.status === 'active' ? 'connected' : 'disabled'}`)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </QueryView>
      <Tabs defaultValue="erp">
        <TabsList>
          <TabsTrigger value="erp">{t('tabs.erp')}</TabsTrigger>
          {can('api_keys:manage') ? <TabsTrigger value="keys">{t('tabs.keys')}</TabsTrigger> : null}
          {can('webhooks:manage') ? <TabsTrigger value="webhooks">{t('tabs.webhooks')}</TabsTrigger> : null}
          <TabsTrigger value="eway">{t('tabs.eway')}</TabsTrigger>
          <TabsTrigger value="runs">{t('tabs.runs')}</TabsTrigger>
        </TabsList>
        <TabsContent value="erp">{canWrite ? <CsvUpload /> : <EmptyState title={t('readOnly')} />}</TabsContent>
        {can('api_keys:manage') ? <TabsContent value="keys"><ApiKeys /></TabsContent> : null}
        {can('webhooks:manage') ? <TabsContent value="webhooks"><Webhooks /></TabsContent> : null}
        <TabsContent value="eway">{canWrite ? <EwayBill /> : <EmptyState title={t('readOnly')} />}</TabsContent>
        <TabsContent value="runs"><DeliveryHistory canRetry={canWrite} /></TabsContent>
      </Tabs>
    </>
  );
}

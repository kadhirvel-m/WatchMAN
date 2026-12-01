'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { toast } from 'sonner';
import { Copy, KeyRound, Plus, Trash2, Upload, Webhook as WebhookIcon } from 'lucide-react';
import { api, type Api } from '@/lib/api/client';
import type { CsvImportResult } from '@/lib/api/types';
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
  const [result, setResult] = useState<CsvImportResult | null>(null);
  const m = useMutation({
    mutationFn: (f: File) => {
      const fd = new FormData();
      fd.set('file', f);
      fd.set('kind', kind);
      return api.uploadErpCsv(fd);
    },
    onSuccess: (r) => {
      setResult(r);
      toast.success(t('imported', { n: r.accepted }));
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
            <p>{t('importResult', { accepted: result.accepted, rejected: result.rejected })}</p>
            {result.errors.length ? (
              <ul className="list-disc ps-5 text-destructive">
                {result.errors.slice(0, 10).map((er) => <li key={er.row}>{t('rowError', { row: er.row, message: er.message })}</li>)}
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
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: api.apiKeys });
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  type V = z.infer<typeof apiKeySchema>;
  const form = useForm<V>({ resolver: zodResolver(apiKeySchema), defaultValues: { name: '', scopes: ['events:read'], expires_in_days: '90' } });
  const create = useMutation({
    mutationFn: (v: V) => api.createApiKey({ name: v.name, scopes: v.scopes, expires_in_days: v.expires_in_days === 'never' ? null : Number(v.expires_in_days) }),
    onSuccess: (k) => {
      setSecret(k.secret);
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
                    <TD className="font-mono text-xs">{k.scopes.join(', ')}</TD>
                    <TD><Time value={k.last_used_at} mode="relative" /></TD>
                    <TD>{k.revoked ? <Badge tone="danger">{t('revoked')}</Badge> : k.expires_at ? <Time value={k.expires_at} mode="date" /> : t('never')}</TD>
                    <TD className="text-end">
                      {!k.revoked ? (
                        <ConfirmDialog
                          trigger={<Button size="sm" variant="ghost" aria-label={t('revokeKey', { name: k.name })}><Trash2 aria-hidden /></Button>}
                          title={t('revokeTitle', { name: k.name })}
                          description={t('revokeDescription')}
                          confirmLabel={t('revoke')}
                          destructive
                          onConfirm={() => revoke.mutateAsync(k.id)}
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
  const hooks = useQuery({ queryKey: ['webhooks'], queryFn: api.webhooks });
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  type V = z.infer<typeof webhookSchema>;
  const form = useForm<V>({ resolver: zodResolver(webhookSchema), defaultValues: { url: '', events: ['alert.raised'] } });
  const create = useMutation({ mutationFn: api.createWebhook, onSuccess: (w) => { setSecret(w.secret); void qc.invalidateQueries({ queryKey: ['webhooks'] }); form.reset(); }, onError: (e) => toast.error(errMsg(e)) });
  const del = useMutation({ mutationFn: api.deleteWebhook, onSuccess: () => void qc.invalidateQueries({ queryKey: ['webhooks'] }) });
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
              {list.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{w.url}</span>
                  <span className="text-xs text-muted-foreground">{w.events.join(', ')}</span>
                  {w.last_delivery_status ? <Badge tone={w.last_delivery_status < 300 ? 'success' : 'danger'}>{w.last_delivery_status}</Badge> : null}
                  <ConfirmDialog
                    trigger={<Button size="sm" variant="ghost" aria-label={t('deleteWebhook')}><Trash2 aria-hidden /></Button>}
                    title={t('deleteWebhook')}
                    confirmLabel={tc('delete')}
                    destructive
                    onConfirm={() => del.mutateAsync(w.id)}
                  />
                </li>
              ))}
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
  const form = useForm<V>({ resolver: zodResolver(ewaySchema), defaultValues: { gstin: '', provider: 'gsp_partner', enabled: true } });
  const m = useMutation({
    mutationFn: (v: V) => (api.saveEwayBill as Api['saveEwayBill'])(v),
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

export function IntegrationsView() {
  const t = useTranslations('integrations');
  const { can } = useMe();
  const list = useQuery({ queryKey: ['integrations'], queryFn: api.integrations });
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
                  <p className="text-xs text-muted-foreground">{i.last_run_at ? <>{t('lastRun')}: <Time value={i.last_run_at} mode="relative" /> · {i.records_last_run ?? 0}</> : t('neverRun')}</p>
                </div>
                <Badge tone={i.status === 'connected' ? 'success' : i.status === 'error' ? 'danger' : 'neutral'}>{t(`status.${i.status}`)}</Badge>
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
        </TabsList>
        <TabsContent value="erp">{canWrite ? <CsvUpload /> : <EmptyState title={t('readOnly')} />}</TabsContent>
        {can('api_keys:manage') ? <TabsContent value="keys"><ApiKeys /></TabsContent> : null}
        {can('webhooks:manage') ? <TabsContent value="webhooks"><Webhooks /></TabsContent> : null}
        <TabsContent value="eway">{canWrite ? <EwayBill /> : <EmptyState title={t('readOnly')} />}</TabsContent>
      </Tabs>
    </>
  );
}

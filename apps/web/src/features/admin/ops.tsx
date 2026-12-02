'use client';
import { useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Eye, Plus, RotateCcw, Square, X } from 'lucide-react';
import { api } from '@/lib/api/client';
import { asArray, asNumber, asRecord, asString } from '@/lib/api/json';
import { AI_PROVIDERS, AI_TASKS, type AiChainStep, type AiProviderConfig, type AiProviderId, type FeatureFlag, type Incident, type IncidentPriority, type IncidentStatus, type Page, type TicketStatus } from '@/lib/api/types';
import { startViewAs } from '@/app/actions';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { formatPaise, cn } from '@/lib/utils';

/** Tenant id → name for platform screens. */
function useTenantNames() {
  const tenants = useQuery({ queryKey: ['admin', 'tenants', 'all'], queryFn: () => api.admin.tenants(), select: (p) => p.items });
  return useMemo(() => {
    const m = new Map((tenants.data ?? []).map((x) => [x.id ?? '', x.name ?? '']));
    return { list: tenants.data ?? [], name: (id: string | null | undefined) => (id ? (m.get(id) ?? id.slice(0, 8)) : '') };
  }, [tenants.data]);
}

// ---------------- feature flags ----------------
export function FlagsAdmin() {
  const t = useTranslations('admin.flags');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const tenants = useTenantNames();
  const list = useQuery({ queryKey: ['admin', 'flags'], queryFn: api.admin.flags });
  const save = useMutation({
    mutationFn: (f: { id: string; enabled: boolean; rollout_percent: number }) => api.admin.updateFlag(f.id, { enabled: f.enabled, rollout_percent: f.rollout_percent }),
    onMutate: async (f) => {
      await qc.cancelQueries({ queryKey: ['admin', 'flags'] });
      const prev = qc.getQueryData<Page<FeatureFlag>>(['admin', 'flags']);
      if (prev) qc.setQueryData<Page<FeatureFlag>>(['admin', 'flags'], { ...prev, items: prev.items.map((x) => (x.id === f.id ? { ...x, ...f } : x)) });
      return { prev };
    },
    onError: (e, _f, ctx) => {
      qc.setQueryData(['admin', 'flags'], ctx?.prev);
      toast.error(errMsg(e));
    },
    onSuccess: () => toast.success(t('saved')),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['admin', 'flags'] }),
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={list} rows={4}>
        {(page) => {
          const globals = page.items.filter((f) => !f.tenant_id && !f.site_id);
          const overrides = page.items.filter((f) => f.tenant_id);
          return (
            <ul className="grid gap-2">
              {globals.map((f) => {
                const id = f.id ?? '';
                const ov = overrides.filter((o) => o.key === f.key);
                return (
                  <li key={id} className="flex flex-col gap-3 rounded-lg border bg-surface p-3 sm:flex-row sm:items-center">
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="font-mono text-sm font-medium">{f.key}{f.is_kill_switch ? <Badge tone="danger" className="ms-2">{t('killSwitch')}</Badge> : null}</span>
                      <span className="text-sm text-muted-foreground">{f.description}</span>
                      {ov.length ? <span className="text-xs text-muted-foreground">{t('overrides', { list: ov.map((o) => `${tenants.name(o.tenant_id)}: ${o.enabled ? 'on' : 'off'}`).join(', ') })}</span> : null}
                    </div>
                    <div className="flex items-center gap-3">
                      <Label htmlFor={`ro-${id}`} className="text-xs text-muted-foreground">{t('rollout')}</Label>
                      <Select id={`ro-${id}`} value={f.rollout_percent ?? 100} onChange={(e) => save.mutate({ id, enabled: Boolean(f.enabled), rollout_percent: Number(e.target.value) })} className="h-9 w-24">
                        {[0, 1, 5, 10, 25, 50, 100].map((p) => <option key={p} value={p}>{p}%</option>)}
                      </Select>
                      <Switch checked={Boolean(f.enabled)} onCheckedChange={(v) => save.mutate({ id, enabled: v, rollout_percent: f.rollout_percent ?? 100 })} aria-label={t('toggle', { key: f.key ?? '' })} />
                    </div>
                  </li>
                );
              })}
            </ul>
          );
        }}
      </QueryView>
    </>
  );
}

// ---------------- AI providers ----------------
/** Default model per provider when a provider is added to a chain. */
const DEFAULT_MODEL: Record<AiProviderId, string> = {
  vertex_gemini: 'gemini-2.5-flash', anthropic: 'claude-haiku', openai: 'gpt-4.1-mini', azure_openai: 'gpt-4.1-mini', bedrock: 'claude-haiku', vllm: 'qwen2.5-vl-7b', ollama: 'qwen2.5-vl-7b', sarvam: 'saarika-v2',
};
const isProvider = (p: unknown): p is AiProviderId => (AI_PROVIDERS as readonly unknown[]).includes(p);

export function chainOf(c: Pick<AiProviderConfig, 'chain'>): AiChainStep[] {
  return asArray(c.chain).flatMap((raw) => {
    const s = asRecord(raw);
    return isProvider(s.provider) ? [{ provider: s.provider, model: asString(s.model, DEFAULT_MODEL[s.provider]), ...(asNumber(s.timeout_ms) ? { timeout_ms: asNumber(s.timeout_ms)! } : {}), ...(asString(s.region) ? { region: asString(s.region) } : {}) }] : [];
  });
}

export function moveInChain<X>(chain: readonly X[], index: number, dir: -1 | 1): X[] {
  const j = index + dir;
  if (j < 0 || j >= chain.length) return [...chain];
  const out = [...chain];
  [out[index], out[j]] = [out[j]!, out[index]!];
  return out;
}

interface ProviderStats {
  provider: AiProviderId;
  calls: number;
  errors: number;
  avgMs: number | null;
  costPaise: number;
}

function PolicyEditor({ policy, tenantName, spentPaise }: { policy: AiProviderConfig; tenantName: string; spentPaise: number }) {
  const t = useTranslations('admin.ai');
  const tc = useTranslations('common');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const initial = chainOf(policy);
  const [chain, setChain] = useState(initial);
  const initialBudget = String((policy.daily_budget_paise ?? 0) / 100);
  const [budget, setBudget] = useState(initialBudget);
  const [add, setAdd] = useState('');
  const dirty = JSON.stringify(chain) !== JSON.stringify(initial) || budget !== initialBudget;
  const valid = chain.length > 0 && Number(budget) >= 0;
  const save = useMutation({
    mutationFn: () => api.admin.updateAiConfig(policy.id ?? '', { chain, daily_budget_paise: Math.round(Number(budget) * 100) }, policy.version),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'ai-policies'] });
      toast.success(t('policySaved'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const name = (p: AiProviderId) => (t.has(`providerNames.${p}`) ? t(`providerNames.${p}`) : p);
  const daily = policy.daily_budget_paise ?? 0;
  const spentPct = daily ? spentPaise / daily : 0;
  const task = policy.task ?? '';
  return (
    <li className="grid gap-3 rounded-lg border bg-surface p-3" data-testid={`policy-${task}-${policy.tenant_id ?? 'default'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t.has(`tasks.${task}`) ? t(`tasks.${task}`) : task}</span>
        <Badge tone={policy.tenant_id ? 'info' : 'neutral'}>{policy.tenant_id ? tenantName : t('defaultPolicy')}</Badge>
        {!policy.enabled ? <Badge tone="warning">{t('disabled')}</Badge> : null}
        <span className={cn('tabular ms-auto text-xs', spentPct > 0.8 ? 'text-warning' : 'text-muted-foreground')}>
          {t('spent', { spent: formatPaise(Math.round(spentPaise), locale), pct: Math.round(spentPct * 100) })}
        </span>
      </div>
      <ol className="grid gap-1" aria-label={t('chain')}>
        {chain.map((s, i) => (
          <li key={s.provider} className="flex items-center gap-2 rounded-md bg-surface-2 px-2 py-1 text-sm">
            <span className="tabular w-5 text-muted-foreground">{i + 1}.</span>
            <span className="flex-1 truncate">{name(s.provider)} <span className="font-mono text-xs text-muted-foreground">{s.model}</span></span>
            {i === 0 ? <Badge tone="primary">{t('primary')}</Badge> : <span className="text-xs text-muted-foreground">{t('fallback')}</span>}
            <Button size="icon" variant="ghost" className="size-8" disabled={i === 0} onClick={() => setChain((c) => moveInChain(c, i, -1))} aria-label={t('moveUp', { name: name(s.provider) })}><ArrowUp aria-hidden /></Button>
            <Button size="icon" variant="ghost" className="size-8" disabled={i === chain.length - 1} onClick={() => setChain((c) => moveInChain(c, i, 1))} aria-label={t('moveDown', { name: name(s.provider) })}><ArrowDown aria-hidden /></Button>
            <Button size="icon" variant="ghost" className="size-8" disabled={chain.length === 1} onClick={() => setChain((c) => c.filter((x) => x.provider !== s.provider))} aria-label={t('remove', { name: name(s.provider) })}><X aria-hidden /></Button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1">
          <Label htmlFor={`add-${policy.id}`} className="text-xs">{t('addProvider')}</Label>
          <div className="flex gap-1">
            <Select id={`add-${policy.id}`} value={add} onChange={(e) => setAdd(e.target.value)} className="h-9">
              <option value="">{tc('choose')}</option>
              {AI_PROVIDERS.filter((p) => !chain.some((s) => s.provider === p)).map((p) => <option key={p} value={p}>{name(p)}</option>)}
            </Select>
            <Button size="sm" variant="outline" disabled={!add || chain.length >= 5} onClick={() => { if (isProvider(add)) setChain((c) => [...c, { provider: add, model: DEFAULT_MODEL[add] }]); setAdd(''); }} aria-label={t('addProvider')}><Plus aria-hidden /></Button>
          </div>
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`b-${policy.id}`} className="text-xs">{t('dailyBudget')}</Label>
          <Input id={`b-${policy.id}`} type="number" min={0} step="100" value={budget} onChange={(e) => setBudget(e.target.value)} className="h-9 w-32" />
        </div>
        <div className="ms-auto flex gap-2">
          <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => { setChain(initial); setBudget(initialBudget); }}><RotateCcw aria-hidden /> {tc('reset')}</Button>
          <ConfirmDialog
            trigger={<Button size="sm" disabled={!dirty || !valid} data-testid="save-policy">{tc('save')}</Button>}
            title={t('confirmSwitch', { task: t.has(`tasks.${task}`) ? t(`tasks.${task}`) : task })}
            description={t('confirmSwitchHint', { chain: chain.map((s) => name(s.provider)).join(' → ') })}
            confirmLabel={t('apply')}
            requireReason
            onConfirm={() => save.mutateAsync()}
          />
        </div>
      </div>
    </li>
  );
}

const TEST_CAPABILITIES = ['chat', 'vision', 'embed', 'tts', 'translate'] as const;

/** Live provider check through the gateway → ai-brain POST /v1/providers/test (WatchMAN staff, audited). */
function ProviderTest() {
  const t = useTranslations('admin.ai');
  const errMsg = useErrorMessage();
  const [provider, setProvider] = useState<AiProviderId>('vertex_gemini');
  const [capability, setCapability] = useState<(typeof TEST_CAPABILITIES)[number]>('chat');
  const m = useMutation({ mutationFn: () => api.admin.testAiProvider(provider, { capability }), onError: (e) => toast.error(errMsg(e)) });
  const name = (p: AiProviderId) => (t.has(`providerNames.${p}`) ? t(`providerNames.${p}`) : p);
  return (
    <Card>
      <CardHeader><div><CardTitle>{t('testTitle')}</CardTitle><CardDescription>{t('testHint')}</CardDescription></div></CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1">
            <Label htmlFor="test-provider">{t('provider')}</Label>
            <Select id="test-provider" value={provider} onChange={(e) => setProvider(e.target.value as AiProviderId)}>
              {AI_PROVIDERS.map((p) => <option key={p} value={p}>{name(p)}</option>)}
            </Select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="test-capability">{t('capability')}</Label>
            <Select id="test-capability" value={capability} onChange={(e) => setCapability(e.target.value as (typeof TEST_CAPABILITIES)[number])}>
              {TEST_CAPABILITIES.map((c) => <option key={c} value={c}>{t(`capabilities.${c}`)}</option>)}
            </Select>
          </div>
          <Button onClick={() => m.mutate()} loading={m.isPending} data-testid="provider-test">{t('runTest')}</Button>
        </div>
        {m.data ? (
          <p role="status" data-testid="provider-test-result" className={cn('rounded-md p-3 text-sm', m.data.ok ? 'bg-success/10 text-success' : 'bg-destructive/10 text-destructive')}>
            {m.data.ok
              ? t('testOk', { provider: name(m.data.provider as AiProviderId), ms: m.data.latency_ms ?? m.data.round_trip_ms ?? 0 })
              : t('testFailed', { provider: name(m.data.provider as AiProviderId), error: m.data.error ?? '' })}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function AiAdmin() {
  const t = useTranslations('admin.ai');
  const locale = useLocale();
  const tenants = useTenantNames();
  const usage = useQuery({ queryKey: ['admin', 'ai-usage'], queryFn: () => api.admin.aiUsage(), select: (p) => p.items, refetchInterval: 30_000 });
  const policies = useQuery({ queryKey: ['admin', 'ai-policies'], queryFn: api.admin.aiConfigs, select: (p) => p.items });
  const [task, setTask] = useState<string>('all');
  // Provider health is derived from recent ai_usage rows (latency, error rate, cost).
  const stats = useMemo<ProviderStats[]>(() => {
    const m = new Map<AiProviderId, ProviderStats>();
    for (const u of usage.data ?? []) {
      if (!isProvider(u.provider)) continue;
      const s = m.get(u.provider) ?? { provider: u.provider, calls: 0, errors: 0, avgMs: null, costPaise: 0 };
      s.avgMs = u.latency_ms ? ((s.avgMs ?? 0) * s.calls + u.latency_ms) / (s.calls + 1) : s.avgMs;
      s.calls += 1;
      if (u.status && u.status !== 'ok') s.errors += 1;
      s.costPaise += u.cost_paise ?? 0;
      m.set(u.provider, s);
    }
    return [...m.values()].sort((a, b) => b.calls - a.calls);
  }, [usage.data]);
  const spentFor = (p: AiProviderConfig) => (usage.data ?? []).filter((u) => u.task === p.task && (!p.tenant_id || u.tenant_id === p.tenant_id) && Date.now() - Date.parse(u.at ?? '') < 86_400_000).reduce((s, u) => s + (u.cost_paise ?? 0), 0);
  const name = (p: AiProviderId) => (t.has(`providerNames.${p}`) ? t(`providerNames.${p}`) : p);
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="grid gap-5">
        <ProviderTest />
        <QueryView query={usage} rows={4} isEmpty={() => stats.length === 0} empty={<EmptyState title={t('noUsage')} />}>
          {() => (
            <Table label={t('providers')}>
              <THead><TR><TH>{t('provider')}</TH><TH>{t('health')}</TH><TH className="text-end">{t('calls')}</TH><TH className="text-end">{t('avgMs')}</TH><TH className="text-end">{t('errors')}</TH><TH className="text-end">{t('cost')}</TH></TR></THead>
              <TBody>
                {stats.map((p) => {
                  const rate = p.calls ? p.errors / p.calls : 0;
                  const state = rate >= 0.5 ? 'down' : rate >= 0.05 ? 'degraded' : 'healthy';
                  return (
                    <TR key={p.provider}>
                      <TD><span className="font-medium">{name(p.provider)}</span><span className="block font-mono text-xs text-muted-foreground">{p.provider}</span></TD>
                      <TD><Badge tone={state === 'healthy' ? 'success' : state === 'degraded' ? 'warning' : 'danger'}>{t(`statuses.${state}`)}</Badge></TD>
                      <TD className="tabular text-end">{p.calls}</TD>
                      <TD className="tabular text-end">{p.avgMs === null ? '—' : Math.round(p.avgMs)}</TD>
                      <TD className="tabular text-end">{(rate * 100).toFixed(1)}%</TD>
                      <TD className="tabular text-end">{formatPaise(Math.round(p.costPaise), locale)}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </QueryView>
        <Card>
          <CardHeader>
            <div><CardTitle>{t('policies')}</CardTitle><CardDescription>{t('policiesHint')}</CardDescription></div>
            <div className="grid gap-1">
              <Label htmlFor="ai-task" className="sr-only">{t('task')}</Label>
              <Select id="ai-task" value={task} onChange={(e) => setTask(e.target.value)} className="h-9">
                <option value="all">{t('allTasks')}</option>
                {AI_TASKS.map((x) => <option key={x} value={x}>{t(`tasks.${x}`)}</option>)}
              </Select>
            </div>
          </CardHeader>
          <CardContent>
            <QueryView query={policies} rows={3}>
              {(pol) => (
                <ul className="grid gap-3">
                  {pol.filter((p) => task === 'all' || p.task === task).map((p) => <PolicyEditor key={`${p.id}-${p.version}`} policy={p} tenantName={tenants.name(p.tenant_id)} spentPaise={spentFor(p)} />)}
                </ul>
              )}
            </QueryView>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

// ---------------- incidents ----------------
const PRIORITIES: IncidentPriority[] = ['p1', 'p2', 'p3', 'p4'];
const INCIDENT_STATUSES: IncidentStatus[] = ['open', 'investigating', 'identified', 'monitoring', 'resolved', 'closed'];
const incidentSchema = z.object({ title: z.string().trim().min(5, 'min').max(140, 'max'), priority: z.enum(['p1', 'p2', 'p3', 'p4']) });

function IncidentRow({ inc }: { inc: Incident }) {
  const t = useTranslations('admin.incidents');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const id = inc.id ?? '';
  const current = (INCIDENT_STATUSES as string[]).includes(inc.status ?? '') ? (inc.status as IncidentStatus) : 'open';
  const [status, setStatus] = useState<IncidentStatus>(current);
  const [note, setNote] = useState('');
  const timeline = useQuery({ queryKey: ['admin', 'incident-timeline', id], queryFn: () => api.admin.incidentTimeline(id), select: (p) => p.items });
  const m = useMutation({
    mutationFn: async () => {
      if (status !== current) await api.admin.updateIncident(id, { status });
      await api.admin.addIncidentNote({ incident_id: id, kind: status !== current ? 'status_change' : 'note', body: note.trim(), internal: true });
    },
    onSuccess: () => {
      setNote('');
      void qc.invalidateQueries({ queryKey: ['admin', 'incidents'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'incident-timeline', id] });
      toast.success(t('updated'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const closed = current === 'resolved' || current === 'closed';
  return (
    <li className="grid gap-3 rounded-lg border bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={inc.priority === 'p1' ? 'danger' : inc.priority === 'p2' ? 'warning' : 'neutral'}>{(inc.priority ?? 'p3').toUpperCase()}</Badge>
        <span className="font-medium">{inc.title}</span>
        <Badge tone={closed ? 'success' : 'info'}>{t(`statuses.${current}`)}</Badge>
        <span className="ms-auto text-xs text-muted-foreground"><Time value={inc.started_at ?? null} /> · {t('affected', { n: inc.affected_tenant_ids?.length ?? 0 })}</span>
      </div>
      {timeline.data?.length ? (
        <ol className="grid gap-1 border-s ps-3 text-sm">
          {timeline.data.map((e) => <li key={e.id}><Time value={e.at ?? null} mode="time" className="text-xs text-muted-foreground" /> {e.body}</li>)}
        </ol>
      ) : null}
      {!closed ? (
        <form className="grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); if (note.trim().length >= 3) m.mutate(); }}>
          <div className="grid gap-1">
            <Label htmlFor={`is-${id}`} className="text-xs">{tc('status')}</Label>
            <Select id={`is-${id}`} value={status} onChange={(e) => setStatus(e.target.value as IncidentStatus)} className="h-9">
              {INCIDENT_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
            </Select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor={`in-${id}`} className="text-xs">{t('update')}</Label>
            <Input id={`in-${id}`} value={note} onChange={(e) => setNote(e.target.value)} className="h-9" maxLength={500} />
          </div>
          <Button type="submit" size="sm" disabled={note.trim().length < 3} loading={m.isPending}>{t('post')}</Button>
        </form>
      ) : null}
    </li>
  );
}

export function IncidentsAdmin() {
  const t = useTranslations('admin.incidents');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const list = useQuery({ queryKey: ['admin', 'incidents'], queryFn: api.admin.incidents, select: (p) => p.items });
  const [open, setOpen] = useState(false);
  type V = z.infer<typeof incidentSchema>;
  const form = useForm<V>({ resolver: zodResolver(incidentSchema), defaultValues: { title: '', priority: 'p2' } });
  const create = useMutation({
    mutationFn: (v: V) => api.admin.createIncident({ kind: 'platform', title: v.title, priority: v.priority, status: 'investigating' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'incidents'] });
      form.reset();
      setOpen(false);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild><Button><Plus aria-hidden /> {t('open')}</Button></DialogTrigger>
            <DialogContent title={t('open')} closeLabel={tc('close')}>
              <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
                <Field label={t('incidentTitle')} required error={form.formState.errors.title ? tv(form.formState.errors.title.message ?? 'required', { n: 5 }) : undefined}><Input {...form.register('title')} /></Field>
                <Field label={t('severity')}>
                  <Select {...form.register('priority')}>
                    {PRIORITIES.map((p) => <option key={p} value={p}>{p.toUpperCase()}</option>)}
                  </Select>
                </Field>
                <DialogFooter><Button type="submit" loading={create.isPending}>{tc('create')}</Button></DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        }
      />
      <QueryView query={list} rows={3} empty={<EmptyState title={t('empty')} />}>
        {(xs) => <ul className="grid gap-3">{xs.map((i) => <IncidentRow key={i.id} inc={i} />)}</ul>}
      </QueryView>
    </>
  );
}

// ---------------- support tickets ----------------
const TICKET_STATUSES: TicketStatus[] = ['open', 'pending_customer', 'pending_internal', 'resolved', 'closed'];

export function SupportAdmin() {
  const t = useTranslations('admin.support');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const tenants = useTenantNames();
  const [status, setStatus] = useState('');
  const list = useQuery({ queryKey: ['admin', 'tickets', status], queryFn: () => api.admin.tickets(status ? { status } : {}), select: (p) => p.items });
  const update = useMutation({
    mutationFn: (v: { id: string; status: TicketStatus }) => api.admin.updateTicket(v.id, { status: v.status }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'tickets'] }),
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 grid max-w-xs gap-1">
        <Label htmlFor="tk-s">{tc('status')}</Label>
        <Select id="tk-s" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{tc('all')}</option>
          {TICKET_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
        </Select>
      </div>
      <QueryView query={list} rows={4} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <Table label={t('title')}>
            <THead><TR><TH>#</TH><TH>{t('tenant')}</TH><TH>{t('subject')}</TH><TH>{t('priority')}</TH><TH>{t('sla')}</TH><TH>{t('opened')}</TH><TH>{tc('status')}</TH></TR></THead>
            <TBody>
              {xs.map((k) => (
                <TR key={k.id}>
                  <TD className="tabular">WM-{k.number}</TD>
                  <TD>{tenants.name(k.tenant_id)}</TD>
                  <TD>{k.subject}</TD>
                  <TD><Badge tone={k.priority === 'p1' ? 'danger' : k.priority === 'p2' ? 'warning' : 'neutral'}>{t.has(`priorities.${k.priority}`) ? t(`priorities.${k.priority}`) : k.priority}</Badge></TD>
                  <TD>{k.sla_due_at ? <Time value={k.sla_due_at} mode="relative" /> : '—'}</TD>
                  <TD><Time value={k.created_at ?? null} mode="relative" /></TD>
                  <TD>
                    <Select aria-label={t('statusFor', { n: k.number ?? 0 })} value={k.status ?? 'open'} onChange={(e) => update.mutate({ id: k.id ?? '', status: e.target.value as TicketStatus })} className="h-9 w-40">
                      {TICKET_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
                    </Select>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}

// ---------------- system health ----------------
export const dlqReplaySchema = z.object({ origin_prefix: z.string().trim().regex(/^wm\.[a-z.]+$/, 'subject') });

/** GPU utilisation / memory (DCGM) and NATS consumer backlog from Prometheus (GET /admin/system/capacity). */
function CapacityPanels() {
  const t = useTranslations('admin.health');
  const q = useQuery({ queryKey: ['admin', 'capacity'], queryFn: api.admin.capacity, refetchInterval: 30_000 });
  const unavailable = (status: string) => (status === 'unavailable' ? t('capacityUnavailable') : t('capacityNoData'));
  return (
    <QueryView query={q} rows={3}>
      {(c) => (
        <div className="grid gap-5 lg:grid-cols-2" data-testid="capacity">
          {c.status === 'unavailable' ? <p role="status" className="rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning lg:col-span-2">{t('capacityDown', { reason: c.reason ?? '' })}</p> : null}
          <Card>
            <CardHeader><CardTitle>{t('gpus')}</CardTitle></CardHeader>
            <CardContent>
              {c.gpus.status !== 'ok' ? (
                <p className="text-sm text-muted-foreground">{unavailable(c.gpus.status)}</p>
              ) : (
                <Table label={t('gpus')}>
                  <THead><TR><TH>{t('gpu')}</TH><TH className="text-end">{t('gpuUtil')}</TH><TH className="text-end">{t('gpuMem')}</TH><TH className="text-end">{t('gpuTemp')}</TH></TR></THead>
                  <TBody>
                    {c.gpus.items.map((g) => {
                      const util = g.util_percent ?? null;
                      return (
                        <TR key={`${g.host}/${g.gpu}`}>
                          <TD><span className="font-mono text-xs">{g.host} #{g.gpu}</span>{g.model ? <span className="block text-xs text-muted-foreground">{g.model}</span> : null}</TD>
                          <TD className="tabular text-end"><Badge tone={util === null ? 'neutral' : util >= 90 ? 'danger' : util >= 70 ? 'warning' : 'success'}>{util === null ? '—' : `${util}%`}</Badge></TD>
                          <TD className="tabular text-end">{g.mem_used_mib != null && g.mem_total_mib ? `${(g.mem_used_mib / 1024).toFixed(1)} / ${(g.mem_total_mib / 1024).toFixed(1)} GiB` : '—'}</TD>
                          <TD className="tabular text-end">{g.temp_c != null ? `${g.temp_c} °C` : '—'}</TD>
                        </TR>
                      );
                    })}
                  </TBody>
                </Table>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>{t('backlog')}</CardTitle></CardHeader>
            <CardContent className="grid gap-3">
              <p className="text-sm">
                {c.dlq.status === 'ok' ? t('dlqDepth', { n: c.dlq.messages ?? 0 }) : unavailable(c.dlq.status)}
              </p>
              {c.queues.status !== 'ok' ? (
                <p className="text-sm text-muted-foreground">{unavailable(c.queues.status)}</p>
              ) : (
                <Table label={t('backlog')}>
                  <THead><TR><TH>{t('consumer')}</TH><TH className="text-end">{t('pending')}</TH><TH className="text-end">{t('ackPending')}</TH></TR></THead>
                  <TBody>
                    {c.queues.items.slice(0, 12).map((x) => (
                      <TR key={`${x.stream}/${x.consumer}`}>
                        <TD><span className="font-mono text-xs">{x.consumer}</span><span className="block text-xs text-muted-foreground">{x.stream}</span></TD>
                        <TD className="tabular text-end"><Badge tone={x.pending > 5000 ? 'danger' : x.pending > 500 ? 'warning' : 'neutral'}>{x.pending}</Badge></TD>
                        <TD className="tabular text-end">{x.ack_pending ?? '—'}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </QueryView>
  );
}

export function HealthAdmin() {
  const t = useTranslations('admin.health');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [prefix, setPrefix] = useState('wm.alert.raise');
  const q = useQuery({ queryKey: ['admin', 'health'], queryFn: api.admin.health, refetchInterval: 15_000 });
  const replay = useMutation({
    mutationFn: (origin_prefix: string) => api.admin.replayDlq({ origin_prefix }),
    onSuccess: (r) => {
      toast.success(t('replayed', { n: r.replayed }));
      void qc.invalidateQueries({ queryKey: ['admin', 'health'] });
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const validPrefix = dlqReplaySchema.safeParse({ origin_prefix: prefix }).success;
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={q} rows={6}>
        {(h) => {
          const streams = Object.entries(h.nats?.streams ?? {});
          const dlq = h.nats?.streams?.WM_DLQ?.messages ?? 0;
          return (
            <div className="grid gap-5">
              <div className="flex flex-wrap gap-2 text-sm">
                <Badge tone={h.database.status === 'ok' ? 'success' : 'danger'}>{t('database', { status: h.database.status, ms: h.database.latency_ms ?? 0 })}</Badge>
                <Badge tone={h.nats?.connected ? 'success' : 'danger'}>{t('nats', { status: h.nats?.status ?? (h.nats?.connected ? 'ok' : 'down') })}</Badge>
                <span className="text-xs text-muted-foreground">{t('asOf')} <Time value={h.at} mode="relative" /></span>
              </div>
              <Table label={t('services')}>
                <THead><TR><TH>{t('service')}</TH><TH>{t('state')}</TH><TH>{t('version')}</TH><TH>{t('instance')}</TH><TH>{t('lastSeen')}</TH></TR></THead>
                <TBody>
                  {Object.entries(h.services ?? {}).map(([name, s]) => (
                    <TR key={name}>
                      <TD className="font-mono text-sm">{name}</TD>
                      <TD><Badge tone={s.stale ? 'danger' : s.status === 'ok' ? 'success' : 'warning'}>{s.stale ? t('states.down') : s.status === 'ok' ? t('states.up') : t('states.degraded')}</Badge></TD>
                      <TD className="tabular">{s.version ?? '—'}</TD>
                      <TD className="font-mono text-xs">{s.instance ?? '—'}</TD>
                      <TD>{s.at ? <Time value={s.at} mode="relative" /> : '—'}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <div className="grid gap-5 lg:grid-cols-2">
                <Table label={t('queues')}>
                  <THead><TR><TH>{t('stream')}</TH><TH className="text-end">{t('messages')}</TH><TH className="text-end">{t('consumers')}</TH></TR></THead>
                  <TBody>
                    {streams.map(([name, x]) => (
                      <TR key={name}><TD className="font-mono text-xs">{name}</TD><TD className="tabular text-end">{x.messages ?? 0}</TD><TD className="tabular text-end">{x.consumers ?? 0}</TD></TR>
                    ))}
                  </TBody>
                </Table>
                <Card>
                  <CardHeader><CardTitle>{t('dlq')}</CardTitle></CardHeader>
                  <CardContent className="grid gap-3">
                    {dlq === 0 ? <p className="text-sm text-muted-foreground">{t('dlqEmpty')}</p> : <p className="text-sm"><Badge tone="warning">{dlq}</Badge> {t('dlqWaiting')}</p>}
                    <div className="flex flex-wrap items-end gap-2">
                      <Field label={t('originPrefix')} error={validPrefix ? undefined : tv('subject')} className="min-w-56 flex-1">
                        <Input value={prefix} onChange={(e) => setPrefix(e.target.value)} className="font-mono" spellCheck={false} />
                      </Field>
                      <ConfirmDialog
                        trigger={<Button size="sm" variant="outline" disabled={!validPrefix} data-testid="dlq-replay">{t('replay')}</Button>}
                        title={t('replayTitle', { subject: prefix })}
                        description={t('replayHint')}
                        confirmLabel={t('replay')}
                        requireReason
                        onConfirm={() => replay.mutateAsync(prefix.trim())}
                      />
                    </div>
                  </CardContent>
                </Card>
              </div>
              <CapacityPanels />
            </div>
          );
        }}
      </QueryView>
    </>
  );
}

// ---------------- maintenance windows ----------------
export const maintenanceSchema = z
  .object({
    tenant_id: z.string().min(1, 'required'),
    site_id: z.string(),
    starts_at: z.string().min(1, 'required'),
    ends_at: z.string().min(1, 'required'),
    reason: z.string().trim().min(5, 'min').max(200, 'max'),
    suppress_non_critical: z.boolean(),
  })
  .refine((v) => !v.starts_at || !v.ends_at || new Date(v.ends_at) > new Date(v.starts_at), { path: ['ends_at'], message: 'range' })
  .refine((v) => !v.starts_at || !v.ends_at || new Date(v.ends_at).getTime() - new Date(v.starts_at).getTime() <= 72 * 3_600_000, { path: ['ends_at'], message: 'maxWindow' });

export function MaintenanceAdmin() {
  const t = useTranslations('admin.maintenance');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const tenants = useTenantNames();
  const list = useQuery({ queryKey: ['admin', 'maintenance'], queryFn: api.admin.maintenance, select: (p) => p.items });
  const [open, setOpen] = useState(false);
  type V = z.infer<typeof maintenanceSchema>;
  const form = useForm<V>({ resolver: zodResolver(maintenanceSchema), defaultValues: { tenant_id: '', site_id: '', starts_at: '', ends_at: '', reason: '', suppress_non_critical: true } });
  const e = form.formState.errors;
  const tenantId = useWatch({ control: form.control, name: 'tenant_id' });
  const sites = useQuery({ queryKey: ['admin', 'sites', tenantId], queryFn: () => api.sites({ tenant_id: tenantId }), enabled: Boolean(tenantId), select: (p) => p.items });
  const create = useMutation({
    mutationFn: (v: V) =>
      api.admin.createMaintenance({ tenant_id: v.tenant_id, ...(v.site_id ? { site_id: v.site_id } : {}), starts_at: new Date(v.starts_at).toISOString(), ends_at: new Date(v.ends_at).toISOString(), reason: v.reason, allow_critical: true }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'maintenance'] });
      form.reset();
      setOpen(false);
      toast.success(t('scheduled'));
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  // Windows cannot be deleted; ending one sets ends_at to now (kept for the audit trail).
  const end = useMutation({
    mutationFn: (id: string) => api.admin.updateMaintenance(id, { ends_at: new Date().toISOString() }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'maintenance'] }),
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild><Button><Plus aria-hidden /> {t('schedule')}</Button></DialogTrigger>
            <DialogContent title={t('schedule')} description={t('scheduleHint')} closeLabel={tc('close')}>
              <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
                <Field label={t('tenant')} required error={e.tenant_id ? tv('required') : undefined}>
                  <Select {...form.register('tenant_id')}>
                    <option value="">{tc('choose')}</option>
                    {tenants.list.map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
                  </Select>
                </Field>
                <Field label={t('site')}>
                  <Select {...form.register('site_id')} disabled={!tenantId}>
                    <option value="">{t('allSites')}</option>
                    {sites.data?.map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
                  </Select>
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t('starts')} required error={e.starts_at ? tv('required') : undefined}><Input type="datetime-local" {...form.register('starts_at')} /></Field>
                  <Field label={t('ends')} required error={e.ends_at ? tv(e.ends_at.message === 'range' ? 'range' : e.ends_at.message === 'maxWindow' ? 'maxWindow' : 'required') : undefined}><Input type="datetime-local" {...form.register('ends_at')} /></Field>
                </div>
                <Field label={t('reason')} required error={e.reason ? tv(e.reason.message ?? 'required', { n: 5 }) : undefined}><Textarea rows={2} {...form.register('reason')} /></Field>
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox className="mt-0.5" {...form.register('suppress_non_critical')} />
                  <span>{t('suppress')}</span>
                </label>
                <DialogFooter><Button type="submit" loading={create.isPending}>{t('schedule')}</Button></DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        }
      />
      <QueryView query={list} rows={3} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <Table label={t('title')}>
            <THead><TR><TH>{t('scope')}</TH><TH>{t('starts')}</TH><TH>{t('ends')}</TH><TH>{t('reason')}</TH><TH>{t('suppression')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
            <TBody>
              {xs.map((m) => {
                const over = Date.parse(m.ends_at ?? '') <= Date.now();
                return (
                  <TR key={m.id}>
                    <TD><Badge>{t(`scopes.${m.site_id ? 'site' : 'tenant'}`)}</Badge> {tenants.name(m.tenant_id)}</TD>
                    <TD><Time value={m.starts_at ?? null} /></TD>
                    <TD><Time value={m.ends_at ?? null} /></TD>
                    <TD>{m.reason}</TD>
                    <TD className="text-xs">{t('suppressShort')}{m.allow_critical ? ` · ${t('criticalAllowed')}` : ''}</TD>
                    <TD className="text-end">
                      {!over ? (
                        <ConfirmDialog trigger={<Button size="sm" variant="ghost" aria-label={t('cancelWindow')}><Square aria-hidden /></Button>} title={t('cancelWindow')} confirmLabel={t('endNow')} destructive onConfirm={() => end.mutateAsync(m.id ?? '')} />
                      ) : null}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}

// ---------------- view as (read-only impersonation) ----------------
export function ViewAsAdmin() {
  const t = useTranslations('admin.viewAs');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const ts = useTranslations('shell');
  const router = useRouter();
  const sp = useSearchParams();
  const tenants = useTenantNames();
  const [tenantId, setTenantId] = useState(sp.get('tenant') ?? '');
  const [userId, setUserId] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const members = useQuery({ queryKey: ['admin', 'members', tenantId], queryFn: () => api.admin.tenantMembers(tenantId), enabled: Boolean(tenantId), select: (p) => p.items });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Card className="max-w-xl">
        <CardContent className="pt-4">
          <form
            noValidate
            className="grid gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!tenantId || !userId) return setError(tv('required'));
              if (reason.trim().length < 5) return setError(tv('reasonMin'));
              setError(undefined);
              setPending(true);
              const r = await startViewAs({ tenantId, userId, reason });
              setPending(false);
              if (!r.ok) return setError(t(`errors.${r.error ?? 'server'}`));
              toast.success(t('started'));
              router.push('/dashboard');
              router.refresh();
            }}
          >
            <Field label={t('tenant')} required>
              <Select value={tenantId} onChange={(e) => { setTenantId(e.target.value); setUserId(''); }}>
                <option value="">{tc('choose')}</option>
                {tenants.list.map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
              </Select>
            </Field>
            <Field label={t('user')} required description={t('userHint')}>
              <Select value={userId} onChange={(e) => setUserId(e.target.value)} disabled={!tenantId}>
                <option value="">{tc('choose')}</option>
                {members.data?.map((m) => <option key={m.membership_id} value={m.user_id}>{m.full_name ?? m.email ?? m.user_id} · {ts.has(`roles.${m.role_key}`) ? ts(`roles.${m.role_key}`) : m.role_key}</option>)}
              </Select>
            </Field>
            <Field label={t('reason')} required description={t('reasonHint')}>
              <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </Field>
            <ul className="list-disc ps-5 text-sm text-muted-foreground">
              <li>{t('rule1')}</li>
              <li>{t('rule2')}</li>
              <li>{t('rule3')}</li>
            </ul>
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            <Button type="submit" loading={pending}><Eye aria-hidden /> {t('start')}</Button>
          </form>
        </CardContent>
      </Card>
    </>
  );
}

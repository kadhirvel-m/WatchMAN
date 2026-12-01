'use client';
import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Eye, FlaskConical, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api/client';
import { AI_TASKS, type AiPolicy, type AiProvider, type FeatureFlag, type Incident } from '@/lib/api/types';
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

// ---------------- feature flags ----------------
export function FlagsAdmin() {
  const t = useTranslations('admin.flags');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const list = useQuery({ queryKey: ['admin', 'flags'], queryFn: api.admin.flags });
  const save = useMutation({
    mutationFn: (f: Pick<FeatureFlag, 'key' | 'enabled' | 'rollout_pct'>) => api.admin.saveFlag(f.key, { enabled: f.enabled, rollout_pct: f.rollout_pct }),
    onMutate: async (f) => {
      await qc.cancelQueries({ queryKey: ['admin', 'flags'] });
      const prev = qc.getQueryData<FeatureFlag[]>(['admin', 'flags']);
      qc.setQueryData<FeatureFlag[]>(['admin', 'flags'], (xs) => xs?.map((x) => (x.key === f.key ? { ...x, ...f } : x)));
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
        {(xs) => (
          <ul className="grid gap-2">
            {xs.map((f) => (
              <li key={f.key} className="flex flex-col gap-3 rounded-lg border bg-surface p-3 sm:flex-row sm:items-center">
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <span className="font-mono text-sm font-medium">{f.key}</span>
                  <span className="text-sm text-muted-foreground">{f.description}</span>
                  {f.tenant_overrides.length ? <span className="text-xs text-muted-foreground">{t('overrides', { list: f.tenant_overrides.map((o) => `${o.tenant_name}: ${o.enabled ? 'on' : 'off'}`).join(', ') })}</span> : null}
                </div>
                <div className="flex items-center gap-3">
                  <Label htmlFor={`ro-${f.key}`} className="text-xs text-muted-foreground">{t('rollout')}</Label>
                  <Select id={`ro-${f.key}`} value={f.rollout_pct} onChange={(e) => save.mutate({ key: f.key, enabled: f.enabled, rollout_pct: Number(e.target.value) })} className="h-9 w-24">
                    {[0, 1, 5, 10, 25, 50, 100].map((p) => <option key={p} value={p}>{p}%</option>)}
                  </Select>
                  <Switch checked={f.enabled} onCheckedChange={(v) => save.mutate({ key: f.key, enabled: v, rollout_pct: f.rollout_pct })} aria-label={t('toggle', { key: f.key })} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </QueryView>
    </>
  );
}

// ---------------- AI providers ----------------
const PROVIDER_TONE: Record<AiProvider['status'], 'success' | 'warning' | 'danger' | 'neutral'> = { healthy: 'success', degraded: 'warning', down: 'danger', disabled: 'neutral' };

export function moveInChain(chain: readonly string[], index: number, dir: -1 | 1): string[] {
  const j = index + dir;
  if (j < 0 || j >= chain.length) return [...chain];
  const out = [...chain];
  [out[index], out[j]] = [out[j]!, out[index]!];
  return out;
}

function PolicyEditor({ policy, providers }: { policy: AiPolicy; providers: AiProvider[] }) {
  const t = useTranslations('admin.ai');
  const tc = useTranslations('common');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [chain, setChain] = useState(policy.chain);
  const [budget, setBudget] = useState(String(policy.daily_budget_paise / 100));
  const [add, setAdd] = useState('');
  const dirty = chain.join() !== policy.chain.join() || Number(budget) * 100 !== policy.daily_budget_paise;
  const valid = chain.length > 0 && Number(budget) >= 0;
  const save = useMutation({
    mutationFn: () => api.admin.saveAiPolicy({ id: policy.id, chain, daily_budget_paise: Math.round(Number(budget) * 100) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'ai-policies'] });
      toast.success(t('policySaved'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const name = (id: string) => providers.find((p) => p.id === id)?.name ?? id;
  const spentPct = policy.daily_budget_paise ? policy.spent_today_paise / policy.daily_budget_paise : 0;
  return (
    <li className="grid gap-3 rounded-lg border bg-surface p-3" data-testid={`policy-${policy.task}-${policy.tenant_id ?? 'default'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t(`tasks.${policy.task}`)}</span>
        <Badge tone={policy.tenant_id ? 'info' : 'neutral'}>{policy.tenant_name ?? t('defaultPolicy')}</Badge>
        <span className={cn('tabular ms-auto text-xs', spentPct > 0.8 ? 'text-warning' : 'text-muted-foreground')}>
          {t('spent', { spent: formatPaise(policy.spent_today_paise, locale), pct: Math.round(spentPct * 100) })}
        </span>
      </div>
      <ol className="grid gap-1" aria-label={t('chain')}>
        {chain.map((id, i) => (
          <li key={id} className="flex items-center gap-2 rounded-md bg-surface-2 px-2 py-1 text-sm">
            <span className="tabular w-5 text-muted-foreground">{i + 1}.</span>
            <span className="flex-1 truncate">{name(id)}</span>
            {i === 0 ? <Badge tone="primary">{t('primary')}</Badge> : <span className="text-xs text-muted-foreground">{t('fallback')}</span>}
            <Button size="icon" variant="ghost" className="size-8" disabled={i === 0} onClick={() => setChain((c) => moveInChain(c, i, -1))} aria-label={t('moveUp', { name: name(id) })}><ArrowUp aria-hidden /></Button>
            <Button size="icon" variant="ghost" className="size-8" disabled={i === chain.length - 1} onClick={() => setChain((c) => moveInChain(c, i, 1))} aria-label={t('moveDown', { name: name(id) })}><ArrowDown aria-hidden /></Button>
            <Button size="icon" variant="ghost" className="size-8" disabled={chain.length === 1} onClick={() => setChain((c) => c.filter((x) => x !== id))} aria-label={t('remove', { name: name(id) })}><X aria-hidden /></Button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1">
          <Label htmlFor={`add-${policy.id}`} className="text-xs">{t('addProvider')}</Label>
          <div className="flex gap-1">
            <Select id={`add-${policy.id}`} value={add} onChange={(e) => setAdd(e.target.value)} className="h-9">
              <option value="">{tc('choose')}</option>
              {providers.filter((p) => !chain.includes(p.id) && p.status !== 'disabled').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            <Button size="sm" variant="outline" disabled={!add} onClick={() => { setChain((c) => [...c, add]); setAdd(''); }}><Plus aria-hidden /></Button>
          </div>
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`b-${policy.id}`} className="text-xs">{t('dailyBudget')}</Label>
          <Input id={`b-${policy.id}`} type="number" min={0} step="100" value={budget} onChange={(e) => setBudget(e.target.value)} className="h-9 w-32" />
        </div>
        <div className="ms-auto flex gap-2">
          <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => { setChain(policy.chain); setBudget(String(policy.daily_budget_paise / 100)); }}><RotateCcw aria-hidden /> {tc('reset')}</Button>
          <ConfirmDialog
            trigger={<Button size="sm" disabled={!dirty || !valid} data-testid="save-policy">{tc('save')}</Button>}
            title={t('confirmSwitch', { task: t(`tasks.${policy.task}`) })}
            description={t('confirmSwitchHint', { chain: chain.map(name).join(' → ') })}
            confirmLabel={t('apply')}
            requireReason
            onConfirm={() => save.mutateAsync()}
          />
        </div>
      </div>
    </li>
  );
}

export function AiAdmin() {
  const t = useTranslations('admin.ai');
  const locale = useLocale();
  const errMsg = useErrorMessage();
  const providers = useQuery({ queryKey: ['admin', 'ai-providers'], queryFn: api.admin.aiProviders, refetchInterval: 30_000 });
  const policies = useQuery({ queryKey: ['admin', 'ai-policies'], queryFn: api.admin.aiPolicies });
  const [task, setTask] = useState<string>('all');
  const test = useMutation({
    mutationFn: api.admin.testAiProvider,
    onSuccess: (r) => (r.ok ? toast.success(t('testOk', { id: r.provider_id, ms: r.latency_ms })) : toast.error(t('testFail', { id: r.provider_id, error: r.error ?? '' }))),
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="grid gap-5">
        <QueryView query={providers} rows={4}>
          {(ps) => (
            <Table label={t('providers')}>
              <THead><TR><TH>{t('provider')}</TH><TH>{t('health')}</TH><TH>{t('circuit')}</TH><TH className="text-end">{t('p95')}</TH><TH className="text-end">{t('errors')}</TH><TH className="text-end">{t('costToday')}</TH><TH><span className="sr-only">{t('test')}</span></TH></TR></THead>
              <TBody>
                {ps.map((p) => (
                  <TR key={p.id}>
                    <TD><span className="font-medium">{p.name}</span><span className="block font-mono text-xs text-muted-foreground">{p.id} · {t(`kinds.${p.kind}`)}</span></TD>
                    <TD><Badge tone={PROVIDER_TONE[p.status]}>{t(`statuses.${p.status}`)}</Badge></TD>
                    <TD><Badge tone={p.circuit === 'closed' ? 'success' : p.circuit === 'open' ? 'danger' : 'warning'}>{t(`circuits.${p.circuit}`)}</Badge></TD>
                    <TD className="tabular text-end">{p.p95_ms ?? '—'}</TD>
                    <TD className="tabular text-end">{(p.error_rate * 100).toFixed(1)}%</TD>
                    <TD className="tabular text-end">{formatPaise(p.cost_today_paise, locale)}</TD>
                    <TD className="text-end">
                      <Button size="sm" variant="outline" onClick={() => test.mutate(p.id)} loading={test.isPending && test.variables === p.id} disabled={p.status === 'disabled'}>
                        <FlaskConical aria-hidden /> {t('test')}
                      </Button>
                    </TD>
                  </TR>
                ))}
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
                  {pol.filter((p) => task === 'all' || p.task === task).map((p) => <PolicyEditor key={`${p.id}-${p.chain.join()}`} policy={p} providers={providers.data ?? []} />)}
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
const incidentSchema = z.object({ title: z.string().trim().min(5, 'min').max(140, 'max'), severity: z.enum(['sev1', 'sev2', 'sev3']) });

function IncidentRow({ inc }: { inc: Incident }) {
  const t = useTranslations('admin.incidents');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [status, setStatus] = useState(inc.status);
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: () => api.admin.updateIncident(inc.id, { status, note: note.trim() }),
    onSuccess: () => {
      setNote('');
      void qc.invalidateQueries({ queryKey: ['admin', 'incidents'] });
      toast.success(t('updated'));
    },
  });
  return (
    <li className="grid gap-3 rounded-lg border bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={inc.severity === 'sev1' ? 'danger' : inc.severity === 'sev2' ? 'warning' : 'neutral'}>{inc.severity.toUpperCase()}</Badge>
        <span className="font-medium">{inc.title}</span>
        <Badge tone={inc.status === 'resolved' ? 'success' : 'info'}>{t(`statuses.${inc.status}`)}</Badge>
        <span className="ms-auto text-xs text-muted-foreground"><Time value={inc.started_at} /> · {t('affected', { n: inc.affected_tenants })}</span>
      </div>
      {inc.timeline.length ? (
        <ol className="grid gap-1 border-s ps-3 text-sm">
          {inc.timeline.map((e, i) => <li key={i}><Time value={e.at} mode="time" className="text-xs text-muted-foreground" /> <span className="font-medium">{e.author}</span>: {e.note}</li>)}
        </ol>
      ) : null}
      {inc.status !== 'resolved' ? (
        <form className="grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); if (note.trim().length >= 3) m.mutate(); }}>
          <div className="grid gap-1">
            <Label htmlFor={`is-${inc.id}`} className="text-xs">{tc('status')}</Label>
            <Select id={`is-${inc.id}`} value={status} onChange={(e) => setStatus(e.target.value as Incident['status'])} className="h-9">
              {(['investigating', 'identified', 'monitoring', 'resolved'] as const).map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
            </Select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor={`in-${inc.id}`} className="text-xs">{t('update')}</Label>
            <Input id={`in-${inc.id}`} value={note} onChange={(e) => setNote(e.target.value)} className="h-9" maxLength={500} />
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
  const list = useQuery({ queryKey: ['admin', 'incidents'], queryFn: api.admin.incidents });
  const [open, setOpen] = useState(false);
  type V = z.infer<typeof incidentSchema>;
  const form = useForm<V>({ resolver: zodResolver(incidentSchema), defaultValues: { title: '', severity: 'sev2' } });
  const create = useMutation({
    mutationFn: api.admin.createIncident,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'incidents'] });
      form.reset();
      setOpen(false);
    },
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
                  <Select {...form.register('severity')}>
                    <option value="sev1">SEV1</option>
                    <option value="sev2">SEV2</option>
                    <option value="sev3">SEV3</option>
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
export function SupportAdmin() {
  const t = useTranslations('admin.support');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const list = useQuery({ queryKey: ['admin', 'tickets', status], queryFn: () => api.admin.tickets({ status }) });
  const update = useMutation({
    mutationFn: (v: { id: string; status: 'open' | 'pending' | 'resolved' | 'closed' }) => api.admin.updateTicket(v.id, { status: v.status }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'tickets'] }),
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 grid max-w-xs gap-1">
        <Label htmlFor="tk-s">{tc('status')}</Label>
        <Select id="tk-s" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{tc('all')}</option>
          {(['open', 'pending', 'resolved', 'closed'] as const).map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
        </Select>
      </div>
      <QueryView query={list} rows={4} empty={<EmptyState title={t('empty')} />}>
        {(xs) => (
          <Table label={t('title')}>
            <THead><TR><TH>#</TH><TH>{t('tenant')}</TH><TH>{t('subject')}</TH><TH>{t('priority')}</TH><TH>{t('assignee')}</TH><TH>{t('opened')}</TH><TH>{tc('status')}</TH></TR></THead>
            <TBody>
              {xs.map((k) => (
                <TR key={k.id}>
                  <TD className="tabular">{k.number}</TD>
                  <TD>{k.tenant_name}</TD>
                  <TD>{k.subject}</TD>
                  <TD><Badge tone={k.priority === 'urgent' ? 'danger' : k.priority === 'high' ? 'warning' : 'neutral'}>{t(`priorities.${k.priority}`)}</Badge></TD>
                  <TD>{k.assignee ?? '—'}</TD>
                  <TD><Time value={k.created_at} mode="relative" /></TD>
                  <TD>
                    <Select aria-label={t('statusFor', { n: k.number })} value={k.status} onChange={(e) => update.mutate({ id: k.id, status: e.target.value as 'open' })} className="h-9 w-32">
                      {(['open', 'pending', 'resolved', 'closed'] as const).map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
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
export function HealthAdmin() {
  const t = useTranslations('admin.health');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'health'], queryFn: api.admin.health, refetchInterval: 15_000 });
  const replay = useMutation({
    mutationFn: api.admin.replayDlq,
    onSuccess: (r) => {
      toast.success(t('replayed', { n: r.replayed }));
      void qc.invalidateQueries({ queryKey: ['admin', 'health'] });
    },
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={q} rows={6}>
        {(h) => (
          <div className="grid gap-5">
            <Table label={t('services')}>
              <THead><TR><TH>{t('service')}</TH><TH>{t('state')}</TH><TH>{t('version')}</TH><TH>{t('replicas')}</TH><TH className="text-end">{t('p95')}</TH></TR></THead>
              <TBody>
                {h.services.map((s) => (
                  <TR key={s.name}>
                    <TD className="font-mono text-sm">{s.name}</TD>
                    <TD><Badge tone={s.status === 'up' ? 'success' : s.status === 'degraded' ? 'warning' : 'danger'}>{t(`states.${s.status}`)}</Badge></TD>
                    <TD className="tabular">{s.version}</TD>
                    <TD className="tabular">{s.replicas}</TD>
                    <TD className="tabular text-end">{s.p95_ms ?? '—'}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <div className="grid gap-5 lg:grid-cols-2">
              <Table label={t('queues')}>
                <THead><TR><TH>{t('stream')}</TH><TH className="text-end">{t('pending')}</TH><TH className="text-end">{t('consumers')}</TH><TH className="text-end">{t('redeliveries')}</TH></TR></THead>
                <TBody>
                  {h.queues.map((x) => (
                    <TR key={x.stream}><TD className="font-mono text-xs">{x.stream}</TD><TD className="tabular text-end">{x.pending}</TD><TD className="tabular text-end">{x.consumers}</TD><TD className="tabular text-end">{x.redeliveries_1h}</TD></TR>
                  ))}
                </TBody>
              </Table>
              <Card>
                <CardHeader><CardTitle>{t('dlq')}</CardTitle></CardHeader>
                <CardContent>
                  {h.dlq.every((d) => d.count === 0) ? <p className="text-sm text-muted-foreground">{t('dlqEmpty')}</p> : (
                    <ul className="grid gap-2">
                      {h.dlq.filter((d) => d.count > 0).map((d) => (
                        <li key={d.subject} className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="font-mono text-xs">{d.subject}</span>
                          <Badge tone="warning">{d.count}</Badge>
                          <span className="text-xs text-muted-foreground">{t('oldest')} <Time value={d.oldest_at} mode="relative" /></span>
                          <ConfirmDialog trigger={<Button size="sm" variant="outline" className="ms-auto">{t('replay')}</Button>} title={t('replayTitle', { subject: d.subject })} description={t('replayHint')} confirmLabel={t('replay')} requireReason onConfirm={() => replay.mutateAsync(d.subject)} />
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
            <Table label={t('gpus')}>
              <THead><TR><TH>{t('node')}</TH><TH className="text-end">{t('util')}</TH><TH className="text-end">{t('memory')}</TH><TH className="text-end">{t('temp')}</TH><TH className="text-end">{t('cameras')}</TH></TR></THead>
              <TBody>
                {h.gpus.map((g) => (
                  <TR key={g.node}>
                    <TD className="font-mono text-sm">{g.node}</TD>
                    <TD className="tabular text-end">{g.util_pct}%</TD>
                    <TD className="tabular text-end">{g.mem_used_gb.toFixed(1)} / {g.mem_total_gb} GB</TD>
                    <TD className={cn('tabular text-end', g.temp_c > 80 && 'text-destructive')}>{g.temp_c}°C</TD>
                    <TD className="tabular text-end">{g.cameras}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        )}
      </QueryView>
    </>
  );
}

// ---------------- maintenance windows ----------------
export const maintenanceSchema = z
  .object({
    scope_type: z.enum(['global', 'tenant', 'site']),
    scope_id: z.string(),
    starts_at: z.string().min(1, 'required'),
    ends_at: z.string().min(1, 'required'),
    reason: z.string().trim().min(5, 'min').max(200, 'max'),
    suppress_non_critical: z.boolean(),
  })
  .refine((v) => v.scope_type === 'global' || v.scope_id.length > 0, { path: ['scope_id'], message: 'required' })
  .refine((v) => !v.starts_at || !v.ends_at || new Date(v.ends_at) > new Date(v.starts_at), { path: ['ends_at'], message: 'range' });

export function MaintenanceAdmin() {
  const t = useTranslations('admin.maintenance');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const list = useQuery({ queryKey: ['admin', 'maintenance'], queryFn: api.admin.maintenance });
  const tenants = useQuery({ queryKey: ['admin', 'tenants', '', ''], queryFn: () => api.admin.tenants({}) });
  const [open, setOpen] = useState(false);
  type V = z.infer<typeof maintenanceSchema>;
  const form = useForm<V>({ resolver: zodResolver(maintenanceSchema), defaultValues: { scope_type: 'tenant', scope_id: '', starts_at: '', ends_at: '', reason: '', suppress_non_critical: true } });
  const e = form.formState.errors;
  const scope = useWatch({ control: form.control, name: 'scope_type' });
  const create = useMutation({
    mutationFn: (v: V) => api.admin.createMaintenance({ ...v, scope_id: v.scope_type === 'global' ? null : v.scope_id, starts_at: new Date(v.starts_at).toISOString(), ends_at: new Date(v.ends_at).toISOString() }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'maintenance'] });
      form.reset();
      setOpen(false);
      toast.success(t('scheduled'));
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const del = useMutation({ mutationFn: api.admin.deleteMaintenance, onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'maintenance'] }) });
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
                <Field label={t('scope')}>
                  <Select {...form.register('scope_type')}>
                    <option value="global">{t('scopes.global')}</option>
                    <option value="tenant">{t('scopes.tenant')}</option>
                  </Select>
                </Field>
                {scope !== 'global' ? (
                  <Field label={t('tenant')} required error={e.scope_id ? tv('required') : undefined}>
                    <Select {...form.register('scope_id')}>
                      <option value="">{tc('choose')}</option>
                      {tenants.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </Select>
                  </Field>
                ) : null}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t('starts')} required error={e.starts_at ? tv('required') : undefined}><Input type="datetime-local" {...form.register('starts_at')} /></Field>
                  <Field label={t('ends')} required error={e.ends_at ? tv(e.ends_at.message === 'range' ? 'range' : 'required') : undefined}><Input type="datetime-local" {...form.register('ends_at')} /></Field>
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
              {xs.map((m) => (
                <TR key={m.id}>
                  <TD><Badge>{t(`scopes.${m.scope.type}`)}</Badge> {m.scope.name}</TD>
                  <TD><Time value={m.starts_at} /></TD>
                  <TD><Time value={m.ends_at} /></TD>
                  <TD>{m.reason}</TD>
                  <TD className="text-xs">{m.suppress_non_critical ? t('suppressShort') : t('none')}</TD>
                  <TD className="text-end">
                    <ConfirmDialog trigger={<Button size="sm" variant="ghost" aria-label={t('cancelWindow')}><Trash2 aria-hidden /></Button>} title={t('cancelWindow')} confirmLabel={tc('delete')} destructive onConfirm={() => del.mutateAsync(m.id)} />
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

// ---------------- view as (read-only impersonation) ----------------
export function ViewAsAdmin() {
  const t = useTranslations('admin.viewAs');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const router = useRouter();
  const sp = useSearchParams();
  const tenants = useQuery({ queryKey: ['admin', 'tenants', '', ''], queryFn: () => api.admin.tenants({}) });
  const [tenantId, setTenantId] = useState(sp.get('tenant') ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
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
              if (!tenantId) return setError(tv('required'));
              if (reason.trim().length < 5) return setError(tv('reasonMin'));
              setError(undefined);
              setPending(true);
              const r = await startViewAs({ tenantId, reason });
              setPending(false);
              if (!r.ok) return setError(t(`errors.${r.error ?? 'server'}`));
              toast.success(t('started'));
              router.push('/dashboard');
              router.refresh();
            }}
          >
            <Field label={t('tenant')} required>
              <Select value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
                <option value="">{tc('choose')}</option>
                {tenants.data?.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.city}</option>)}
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

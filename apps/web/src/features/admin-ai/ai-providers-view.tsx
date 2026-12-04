'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations, useNow } from 'next-intl';
import { toast } from 'sonner';
import { Activity, ArrowDown, ArrowUp, BrainCircuit, CircleGauge, IndianRupee, Plus, RotateCcw, Shuffle, X, Zap } from 'lucide-react';
import { ApiError, api } from '@/lib/api/client';
import { AI_PROVIDERS, AI_TASKS, type AiChainStep, type AiProviderConfig, type AiProviderId } from '@/lib/api/types';
import { cn, formatPaise } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton, buttonVariants } from '@/components/ds/button';
import { Input, Label } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { useMe } from '@/components/common/me-context';
import { ConflictNotice, LabeledControl, LiveStamp, Meter, NativeSelect, PanelCard, ReasonDialog, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { useLookups } from '@/features/admin-shared/queries';
import { DEFAULT_MODEL, MAX_CHAIN, breakerOf, chainOf, healthOf, isProvider, moveInChain, providerStats, spentFor, type AiUsageRow } from './ai-data';

const DAY = 86_400_000;
const HEALTH_TONE = { healthy: 'success', degraded: 'warning', down: 'danger' } as const;
const BREAKER_TONE = { closed: 'success', half_open: 'warning', open: 'danger' } as const;
const TEST_CAPABILITIES = ['chat', 'vision', 'embed', 'stt', 'tts', 'translate'] as const;
type Capability = (typeof TEST_CAPABILITIES)[number];

export const useAiUsageRecent = () =>
  useQuery({ queryKey: ['admin', 'ai-usage'], queryFn: () => api.admin.aiUsage(), select: (p) => p.items, refetchInterval: 30_000 });
export const useAiPolicies = () => useQuery({ queryKey: ['admin', 'ai-policies'], queryFn: api.admin.aiConfigs, select: (p) => p.items });

function useProviderName() {
  const t = useTranslations('aiProviders');
  return (p: string) => (t.has(`providerNames.${p}`) ? t(`providerNames.${p}`) : p);
}

function PolicyEditor({ policy, tenantName, usage, canWrite }: { policy: AiProviderConfig; tenantName: string; usage: AiUsageRow[]; canWrite: boolean }) {
  const t = useTranslations('aiProviders');
  const tc = useTranslations('common');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const name = useProviderName();
  const initial = useMemo(() => chainOf(policy), [policy]);
  const [chain, setChain] = useState<AiChainStep[]>(initial);
  const initialBudget = String((policy.daily_budget_paise ?? 0) / 100);
  const [budget, setBudget] = useState(initialBudget);
  const [add, setAdd] = useState('');
  const [conflict, setConflict] = useState(false);
  const budgetNum = Number(budget);
  const budgetError = budget.trim() === '' || !Number.isFinite(budgetNum) || budgetNum < 0 ? t('errorsMsg.budget') : null;
  const dirty = JSON.stringify(chain) !== JSON.stringify(initial) || budget !== initialBudget;
  const save = useMutation({
    mutationFn: () => api.admin.updateAiConfig(policy.id ?? '', { chain, daily_budget_paise: Math.round(budgetNum * 100) }, policy.version),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'ai-policies'] });
      toast.success(t('policySaved'));
    },
    onError: (e) => {
      if (e instanceof ApiError && (e.status === 412 || e.status === 409)) setConflict(true);
      else toast.error(errMsg(e));
    },
  });
  const task = policy.task ?? '';
  const taskLabel = t.has(`tasks.${task}`) ? t(`tasks.${task}`) : task;
  const daily = policy.daily_budget_paise ?? 0;
  const spent = spentFor(usage, policy, DAY);
  const pct = daily ? Math.round((spent / daily) * 100) : null;
  const alertAt = policy.alert_at_percent ?? 80;
  const listId = `chain-${policy.id}`;
  return (
    <section className="grid gap-3 rounded-lg border border-border bg-surface p-3" data-testid={`policy-${task}-${policy.tenant_id ?? 'default'}`} aria-labelledby={`${listId}-h`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`${listId}-h`} className="text-sm font-semibold">{taskLabel}</h3>
        <Badge size="sm" tone={policy.tenant_id ? 'info' : 'neutral'}>{policy.tenant_id ? tenantName : t('defaultPolicy')}</Badge>
        {!policy.enabled ? <Badge size="sm" tone="warning">{t('disabled')}</Badge> : null}
        {policy.pii_redaction ? <Badge size="sm" tone="neutral">{t('piiRedaction')}</Badge> : null}
        <span className={cn('tabular ms-auto text-xs', pct !== null && pct >= alertAt ? 'text-warning' : 'text-muted-foreground')}>
          {t('spent', { spent: formatPaise(Math.round(spent), locale), pct: pct ?? 0 })}
        </span>
      </div>
      {daily ? <Meter value={pct} label={t('budgetUsed', { task: taskLabel })} warnAt={alertAt} dangerAt={100} hideValue /> : null}
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); void qc.invalidateQueries({ queryKey: ['admin', 'ai-policies'] }); }} /> : null}
      <ol className="grid gap-1" aria-label={t('chainFor', { task: taskLabel })}>
        {chain.map((s, i) => (
          <li key={s.provider} className="flex min-w-0 items-center gap-2 rounded-md bg-surface-2 px-2 py-1 text-sm">
            <span className="tabular w-5 shrink-0 text-muted-foreground">{i + 1}.</span>
            <span className="min-w-0 flex-1 truncate">
              {name(s.provider)} <span className="font-mono text-xs text-muted-foreground">{s.model}</span>
            </span>
            {i === 0 ? <Badge size="sm" tone="brand">{t('primary')}</Badge> : <span className="hidden text-xs text-muted-foreground sm:inline">{t('fallback')}</span>}
            <IconButton size="sm" variant="ghost" disabled={!canWrite || i === 0} onClick={() => setChain((c) => moveInChain(c, i, -1))} label={t('moveUp', { name: name(s.provider) })}><ArrowUp aria-hidden /></IconButton>
            <IconButton size="sm" variant="ghost" disabled={!canWrite || i === chain.length - 1} onClick={() => setChain((c) => moveInChain(c, i, 1))} label={t('moveDown', { name: name(s.provider) })}><ArrowDown aria-hidden /></IconButton>
            <IconButton size="sm" variant="ghost" disabled={!canWrite || chain.length === 1} onClick={() => setChain((c) => c.filter((x) => x.provider !== s.provider))} label={t('remove', { name: name(s.provider) })}><X aria-hidden /></IconButton>
          </li>
        ))}
      </ol>
      {canWrite ? (
        <div className="flex flex-wrap items-end gap-2">
          <LabeledControl label={t('addProvider')} htmlFor={`add-${policy.id}`}>
            <div className="flex gap-1">
              <NativeSelect id={`add-${policy.id}`} value={add} onChange={(e) => setAdd(e.target.value)} size="sm" className="w-44">
                <option value="">{tc('choose')}</option>
                {AI_PROVIDERS.filter((p) => !chain.some((s) => s.provider === p)).map((p) => <option key={p} value={p}>{name(p)}</option>)}
              </NativeSelect>
              <IconButton size="sm" variant="secondary" disabled={!add || chain.length >= MAX_CHAIN} label={t('addProvider')} onClick={() => { if (isProvider(add)) setChain((c) => [...c, { provider: add, model: DEFAULT_MODEL[add] }]); setAdd(''); }}><Plus aria-hidden /></IconButton>
            </div>
          </LabeledControl>
          <div className="grid gap-1">
            <Label htmlFor={`b-${policy.id}`} className="text-xs">{t('dailyBudget')}</Label>
            <Input id={`b-${policy.id}`} type="number" inputMode="decimal" min={0} step="100" value={budget} onChange={(e) => setBudget(e.target.value)} className="h-8 w-32" aria-invalid={budgetError ? true : undefined} aria-describedby={budgetError ? `be-${policy.id}` : undefined} />
            {budgetError ? <span id={`be-${policy.id}`} role="alert" className="text-xs text-destructive">{budgetError}</span> : null}
          </div>
          <div className="ms-auto flex gap-2">
            <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => { setChain(initial); setBudget(initialBudget); }}><RotateCcw aria-hidden /> {tc('reset')}</Button>
            <ReasonDialog
              trigger={<Button size="sm" disabled={!dirty || Boolean(budgetError)} data-testid="save-policy">{tc('save')}</Button>}
              title={t('confirmSwitch', { task: taskLabel })}
              description={t('confirmSwitchHint', { chain: chain.map((s) => name(s.provider)).join(' → ') })}
              confirmLabel={t('apply')}
              tone="default"
              onConfirm={() => save.mutateAsync()}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}

function ProviderTest({ canWrite }: { canWrite: boolean }) {
  const t = useTranslations('aiProviders');
  const errMsg = useErrorMessage();
  const name = useProviderName();
  const [provider, setProvider] = useState<AiProviderId>('vertex_gemini');
  const [capability, setCapability] = useState<Capability>('chat');
  const [model, setModel] = useState('');
  const m = useMutation({ mutationFn: () => api.admin.testAiProvider(provider, { capability, ...(model.trim() ? { model: model.trim() } : {}) }), onError: (e) => toast.error(errMsg(e)) });
  return (
    <PanelCard title={t('testTitle')} description={t('testHint')} icon={<Zap />}>
      <div className="grid gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <LabeledControl label={t('provider')} htmlFor="test-provider">
            <NativeSelect id="test-provider" value={provider} onChange={(e) => setProvider(e.target.value as AiProviderId)} className="w-48">
              {AI_PROVIDERS.map((p) => <option key={p} value={p}>{name(p)}</option>)}
            </NativeSelect>
          </LabeledControl>
          <LabeledControl label={t('capability')} htmlFor="test-capability">
            <NativeSelect id="test-capability" value={capability} onChange={(e) => setCapability(e.target.value as Capability)} className="w-40">
              {TEST_CAPABILITIES.map((c) => <option key={c} value={c}>{t(`capabilities.${c}`)}</option>)}
            </NativeSelect>
          </LabeledControl>
          <LabeledControl label={t('model')} htmlFor="test-model">
            <Input id="test-model" value={model} onChange={(e) => setModel(e.target.value)} placeholder={DEFAULT_MODEL[provider]} className="h-9 w-44 font-mono" spellCheck={false} />
          </LabeledControl>
          <Button onClick={() => m.mutate()} loading={m.isPending} disabled={!canWrite} data-testid="provider-test">{t('runTest')}</Button>
        </div>
        {m.data ? (
          <p role="status" data-testid="provider-test-result" className={cn('rounded-md p-3 text-sm', m.data.ok ? 'bg-success-muted text-success' : 'bg-destructive-muted text-destructive')}>
            {m.data.ok ? t('testOk', { provider: name(m.data.provider), ms: m.data.latency_ms ?? m.data.round_trip_ms ?? 0 }) : t('testFailed', { provider: name(m.data.provider), error: m.data.error ?? '' })}
            {m.data.model ? <span className="ms-1 font-mono text-xs opacity-80">({m.data.model})</span> : null}
          </p>
        ) : null}
      </div>
    </PanelCard>
  );
}

export function AiProvidersView() {
  const t = useTranslations('aiProviders');
  const f = useFormatter();
  const locale = useLocale();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:ai') && online;
  const look = useLookups();
  const usage = useAiUsageRecent();
  const policies = useAiPolicies();
  const name = useProviderName();
  const [task, setTask] = useState<string>('all');
  const stats = useMemo(() => providerStats(usage.data ?? []), [usage.data]);
  const rows = usage.data ?? [];
  const calls = rows.length;
  const nowMs = useNow({ updateInterval: 60_000 }).getTime();
  const errors = rows.filter((u) => u.status && u.status !== 'ok').length;
  const fallbacks = rows.filter((u) => u.fallback_from).length;
  const spentToday = rows.filter((u) => nowMs - Date.parse(u.at ?? '') < DAY).reduce((s, u) => s + (u.cost_paise ?? 0), 0);
  const budgetToday = (policies.data ?? []).reduce((s, p) => s + (p.daily_budget_paise ?? 0), 0);
  const openBreakers = stats.filter((s) => breakerOf(s) === 'open').length;
  return (
    <div data-testid="ai-providers">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        meta={<LiveStamp at={usage.dataUpdatedAt || null} onRefresh={() => void usage.refetch()} refreshing={usage.isFetching} />}
        actions={<Link href="/admin/ai/cost" className={buttonVariants({ variant: 'secondary', size: 'sm' })}><IndianRupee aria-hidden />{t('costLink')}</Link>}
      />
      <WriteGuard canWrite={can('admin:ai')} className="mb-4" />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.calls')} icon={<Activity />} loading={usage.isPending} value={f.number(calls)} hint={t('stats.callsHint')} />
        <Stat label={t('stats.errors')} icon={<CircleGauge />} loading={usage.isPending} value={f.number(calls ? errors / calls : 0, { style: 'percent', maximumFractionDigits: 1 })} hint={t('stats.breakers', { n: openBreakers })} />
        <Stat label={t('stats.fallbacks')} icon={<Shuffle />} loading={usage.isPending} value={f.number(fallbacks)} hint={t('stats.fallbacksHint')} />
        <Stat label={t('stats.spend')} icon={<IndianRupee />} loading={usage.isPending || policies.isPending} value={formatPaise(Math.round(spentToday), locale)} hint={t('stats.spendHint', { budget: formatPaise(budgetToday, locale) })} />
      </section>
      <div className="grid gap-4">
        <PanelCard title={t('providers')} description={t('providersHint')} icon={<BrainCircuit />} query={usage} bodyClassName="p-0">
          {stats.length === 0 ? (
            <EmptyState title={t('noUsage')} />
          ) : (
            <Table label={t('providers')}>
              <THead>
                <TR>
                  <TH>{t('provider')}</TH>
                  <TH>{t('health')}</TH>
                  <TH>{t('breaker')}</TH>
                  <TH className="text-end">{t('calls')}</TH>
                  <TH className="text-end">{t('avgMs')}</TH>
                  <TH className="text-end">{t('p95')}</TH>
                  <TH className="text-end">{t('errors')}</TH>
                  <TH className="text-end">{t('fallbacks')}</TH>
                  <TH className="text-end">{t('cost')}</TH>
                </TR>
              </THead>
              <TBody>
                {stats.map((p) => {
                  const health = healthOf(p);
                  const br = breakerOf(p);
                  return (
                    <TR key={p.provider}>
                      <TD><span className="font-medium">{name(p.provider)}</span><span className="block font-mono text-xs text-muted-foreground">{p.provider}</span></TD>
                      <TD><Badge size="sm" tone={HEALTH_TONE[health]}>{t(`statuses.${health}`)}</Badge></TD>
                      <TD><Badge size="sm" tone={BREAKER_TONE[br]}>{t(`breakers.${br}`)}</Badge></TD>
                      <TD className="tabular text-end">{f.number(p.calls)}</TD>
                      <TD className="tabular text-end">{p.avgMs === null ? '—' : f.number(Math.round(p.avgMs))}</TD>
                      <TD className="tabular text-end">{p.p95Ms === null ? '—' : f.number(Math.round(p.p95Ms))}</TD>
                      <TD className="tabular text-end">{f.number(p.calls ? p.errors / p.calls : 0, { style: 'percent', maximumFractionDigits: 1 })}</TD>
                      <TD className="tabular text-end">{f.number(p.fallbacks)}</TD>
                      <TD className="tabular text-end">{formatPaise(Math.round(p.costPaise), locale)}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </PanelCard>
        <PanelCard
          title={t('policies')}
          description={t('policiesHint')}
          query={policies}
          actions={
            <LabeledControl label={t('task')} htmlFor="ai-task" className="[&_label]:sr-only">
              <NativeSelect id="ai-task" size="sm" value={task} onChange={(e) => setTask(e.target.value)} className="w-48">
                <option value="all">{t('allTasks')}</option>
                {AI_TASKS.map((x) => <option key={x} value={x}>{t(`tasks.${x}`)}</option>)}
              </NativeSelect>
            </LabeledControl>
          }
        >
          {(() => {
            const shown = (policies.data ?? []).filter((p) => task === 'all' || p.task === task);
            if (!shown.length) return <EmptyState title={t('noPolicies')} />;
            return (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {shown.map((p) => <PolicyEditor key={`${p.id}-${p.version}`} policy={p} tenantName={look.tenantName(p.tenant_id)} usage={rows} canWrite={canWrite} />)}
              </div>
            );
          })()}
        </PanelCard>
        <ProviderTest canWrite={canWrite} />
      </div>
    </div>
  );
}

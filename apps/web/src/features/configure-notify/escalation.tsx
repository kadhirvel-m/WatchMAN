'use client';
/**
 * Escalation chains: list (default, levels, rules using it, delete guarded by 409 in-use/default), new and
 * builder. The builder edits levels on a timeline: wait since the alert, channels, targets (people, roles,
 * WatchMAN support). zod validation (1–5 levels, first at 0 s, strictly increasing waits, ≥1 target, ≥1
 * channel), a live "who hears what, when" simulation, If-Match / 412 and P13 version history.
 */
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { ArrowDown, ArrowUp, BellRing, Clock, Headset, MessageCircle, Phone, Plus, Smartphone, Star, Trash2, UserRound } from 'lucide-react';
import { ApiError, del, patch, post } from '@/lib/api/client';
import { SEVERITIES } from '@/lib/api/types';
import { asArray, asNumber, asRecord } from '@/lib/api/json';
import { useCrumb } from '@/components/shell/shell-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Checkbox, Switch } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { ErrorState, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useEscalationPolicies, useEscalationPolicy, useMembers, useRuleConfigs } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, ifMatch, isConflict, LinkButton, PageSkeleton, problemDetail, Section, useUrlTab, useWriteAccess } from '@/features/configure-shared/ui';
import { VersionHistory } from '@/features/configure-shared/versions';

export const CHANNELS = ['whatsapp', 'voice', 'sms', 'push'] as const;
export type Channel = (typeof CHANNELS)[number];
export interface Target { user_id?: string; role?: string; watchman_support?: boolean }
export interface Level { after_s: number; channels: Channel[]; targets: Target[] }
const ROLES = ['owner', 'manager', 'supervisor', 'guard'] as const;
const CH_ICON: Record<Channel, React.ReactNode> = { whatsapp: <MessageCircle />, voice: <Phone />, sms: <Smartphone />, push: <BellRing /> };

export function readLevels(v: unknown): Level[] {
  return asArray(v).map(asRecord).sort((a, b) => (asNumber(a.after_s) ?? 0) - (asNumber(b.after_s) ?? 0)).map((l) => ({
    after_s: asNumber(l.after_s) ?? 0,
    channels: asArray(l.channels).filter((c): c is Channel => (CHANNELS as readonly unknown[]).includes(c)),
    targets: asArray(l.targets).map(asRecord).map((x) => ({ ...(typeof x.user_id === 'string' ? { user_id: x.user_id } : {}), ...(typeof x.role === 'string' ? { role: x.role } : {}), ...(x.watchman_support === true ? { watchman_support: true } : {}) })),
  }));
}

/** zod schema for a chain; messages are keys in the escalation namespace. */
export const chainSchema = z.object({
  name: z.string().trim().min(1, 'errors.name').max(120, 'errors.nameLong'),
  min_severity: z.enum(SEVERITIES),
  repeat_last_level: z.boolean(),
  is_default: z.boolean(),
  levels: z.array(z.object({
    after_s: z.number().int().min(0).max(86_400),
    channels: z.array(z.enum(CHANNELS)).min(1, 'errors.channels'),
    targets: z.array(z.object({ user_id: z.string().optional(), role: z.string().optional(), watchman_support: z.boolean().optional() })).min(1, 'errors.targets'),
  })).min(1, 'errors.levels').max(5, 'errors.levels'),
}).superRefine((v, ctx) => {
  v.levels.forEach((l, i) => {
    if (i === 0 && l.after_s !== 0) ctx.addIssue({ code: 'custom', path: ['levels', i, 'after_s'], message: 'errors.firstImmediate' });
    if (i > 0 && l.after_s <= v.levels[i - 1]!.after_s) ctx.addIssue({ code: 'custom', path: ['levels', i, 'after_s'], message: 'errors.increasing' });
  });
});
export type Chain = z.infer<typeof chainSchema>;

export function chainIssues(c: Chain): Record<string, string> {
  const r = chainSchema.safeParse(c);
  if (r.success) return {};
  return Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message]));
}

// ---------------------------------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------------------------------
interface Row { id: string; name: string; isDefault: boolean; levels: number; first: string; last: number; rules: number; severity: string; updated: string | null }

export function EscalationChains() {
  const t = useTranslations('escalation');
  const tc = useTranslations('cfgCommon');
  const ts = useTranslations('severity');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('notifications:write');
  const q = useEscalationPolicies();
  const rules = useRuleConfigs();
  const rows = useMemo<Row[]>(() => (q.data ?? []).filter((p) => !p.deleted_at).map((p) => {
    const lv = readLevels(p.levels);
    return { id: p.id ?? '', name: p.name ?? '', isDefault: !!p.is_default, levels: lv.length, first: lv[0]?.channels.map((c) => t(`channels.${c}`)).join(', ') ?? '—', last: Math.round((lv.at(-1)?.after_s ?? 0) / 60), rules: (rules.data ?? []).filter((r) => r.escalation_policy_id === p.id).length, severity: p.min_severity ?? 'medium', updated: p.updated_at ?? null };
  }), [q.data, rules.data, t]);
  const remove = useMutation({
    mutationFn: (r: Row) => del('/escalation-policies/{id}', { params: { id: r.id } }),
    onSuccess: (_x, r) => { void qc.invalidateQueries({ queryKey: ['escalation-policies'] }); toast.success(t('deleted', { name: r.name })); },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 409 ? problemDetail(e) ?? errMsg(e) : errMsg(e)),
  });
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => <span className="flex items-center gap-1.5 font-medium">{c.getValue()}{c.row.original.isDefault ? <Badge tone="gold" size="sm"><Star aria-hidden className="size-3" />{t('default')}</Badge> : null}</span> }),
    h.accessor('levels', { id: 'levels', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
    h.accessor('first', { id: 'first' }),
    h.accessor('last', { id: 'last', cell: (c) => <span className="tabular">{t('minutes', { n: c.getValue() })}</span> }),
    h.accessor('severity', { id: 'severity', filterFn: 'inSet', cell: (c) => t('fromSeverity', { s: ts(c.getValue()) }) }),
    h.accessor('rules', { id: 'rules', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
    h.accessor('updated', { id: 'updated', cell: (c) => <Time value={c.getValue()} mode="relative" className="text-xs" /> }),
    h.display({ id: 'actions', cell: (c) => (access.allowed && !c.row.original.isDefault ? (
      <ConfirmDialog trigger={<Button size="xs" variant="ghost" aria-label={t('deleteNamed', { name: c.row.original.name })} onClick={(e) => e.stopPropagation()}><Trash2 aria-hidden /></Button>} title={t('deleteTitle', { name: c.row.original.name })} description={c.row.original.rules ? t('deleteInUse', { count: c.row.original.rules }) : t('deleteDesc')} confirmLabel={tc('delete')} confirmText={c.row.original.name} onConfirm={() => remove.mutateAsync(c.row.original)} />
    ) : null) }),
  ], [h, t, tc, ts, access.allowed, remove]);
  const info: Record<string, GridColumnInfo<Row>> = { name: { label: tc('name'), pinned: true }, levels: { label: t('levelsCol'), align: 'end' }, first: { label: t('firstCol') }, last: { label: t('lastCol'), align: 'end' }, severity: { label: t('severityCol') }, rules: { label: t('rulesCol'), align: 'end' }, updated: { label: tc('updated'), align: 'end' }, actions: { label: tc('actions'), align: 'end', csv: () => '' } };
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={access.allowed ? <LinkButton href="/escalation-chains/new" variant="primary" size="md" data-testid="add-chain"><Plus aria-hidden />{t('add')}</LinkButton> : undefined} />
      <AccessBanner reason={access.reason} />
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={t('title')}
        urlKey="chains"
        csvName="escalation-chains"
        loading={q.isPending}
        error={q.error}
        onRetry={() => void q.refetch()}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        onRowClick={(r) => router.push(`/escalation-chains/${r.id}`)}
        facets={[{ columnId: 'severity', label: t('severityCol'), options: SEVERITIES.map((s) => ({ value: s, label: ts(s) })) }]}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// Builder (new + edit)
// ---------------------------------------------------------------------------------------------------
const NEW_CHAIN: Chain = {
  name: '', min_severity: 'medium', repeat_last_level: false, is_default: false,
  levels: [
    { after_s: 0, channels: ['whatsapp', 'push'], targets: [{ role: 'manager' }] },
    { after_s: 180, channels: ['voice', 'whatsapp'], targets: [{ role: 'owner' }] },
  ],
};

export function EscalationChainNew() {
  return <ChainBuilder initial={NEW_CHAIN} />;
}

const TABS = ['levels', 'history'] as const;

export function EscalationChainBuilder({ id }: { id: string }) {
  const q = useEscalationPolicy(id);
  useCrumb(q.data?.name ?? null);
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const p = q.data;
  const init: Chain = { name: p.name ?? '', min_severity: (SEVERITIES as readonly string[]).includes(p.min_severity ?? '') ? (p.min_severity as Chain['min_severity']) : 'medium', repeat_last_level: !!p.repeat_last_level, is_default: !!p.is_default, levels: readLevels(p.levels) };
  return <ChainBuilder key={p.version ?? 0} initial={init} policy={{ id: p.id!, version: p.version ?? null }} reload={() => void q.refetch()} />;
}

function ChainBuilder({ initial, policy, reload }: { initial: Chain; policy?: { id: string; version: number | null }; reload?: () => void }) {
  const t = useTranslations('escalation');
  const tc = useTranslations('cfgCommon');
  const ts = useTranslations('severity');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('notifications:write');
  const members = useMembers();
  const [f, setF] = useState<Chain>(initial);
  const [tab, setTab] = useUrlTab(TABS, 'levels');
  const [conflict, setConflict] = useState(false);
  const [touched, setTouched] = useState(false);
  const issues = chainIssues(f);
  const err = (path: string) => (touched && issues[path] ? t(issues[path]!) : undefined);
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  const dis = !access.allowed;
  const body = () => ({ name: f.name.trim(), min_severity: f.min_severity, repeat_last_level: f.repeat_last_level, is_default: f.is_default, levels: f.levels.map((l, i) => ({ level: i, after_s: l.after_s, channels: l.channels, targets: l.targets })) });
  const save = useMutation({
    mutationFn: () => (policy ? patch('/escalation-policies/{id}', { params: { id: policy.id }, headers: ifMatch(policy.version), body: body() }) : post('/escalation-policies', { body: body() })),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['escalation-policies'] });
      void qc.invalidateQueries({ queryKey: ['notification-settings'] });
      toast.success(policy ? t('saved') : t('created', { name: f.name.trim() }));
      if (!policy) router.push(`/escalation-chains/${p.id}`);
    },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const setLevel = (i: number, p: Partial<Level>) => setF({ ...f, levels: f.levels.map((l, j) => (j === i ? { ...l, ...p } : l)) });
  // Reordering swaps who/how between two levels; the wait times stay with their position.
  const move = (i: number, d: -1 | 1) => {
    const a = f.levels.map((l) => ({ ...l }));
    const x = a[i]!;
    const y = a[i + d]!;
    a[i] = { ...y, after_s: x.after_s };
    a[i + d] = { ...x, after_s: y.after_s };
    setF({ ...f, levels: a });
  };
  const targetLabel = (x: Target) => (x.watchman_support ? t('support') : x.role ? t(`roles.${x.role}`) : members.data?.find((m) => m.user_id === x.user_id)?.full_name ?? '—');
  const isOn = (l: Level, x: Target) => l.targets.some((y) => (x.user_id && y.user_id === x.user_id) || (x.role && y.role === x.role) || (x.watchman_support && y.watchman_support));
  const toggleTarget = (i: number, x: Target, on: boolean) => {
    const l = f.levels[i]!;
    setLevel(i, { targets: on ? [...l.targets, x] : l.targets.filter((y) => !((x.user_id && y.user_id === x.user_id) || (x.role && y.role === x.role) || (x.watchman_support && y.watchman_support))) });
  };
  const onSave = () => {
    setTouched(true);
    if (Object.keys(issues).length) return toast.error(t('fixErrors'));
    save.mutate();
  };

  const builder = (
    <div className="grid gap-4 xl:grid-cols-[1fr_20rem]">
      <div className="grid content-start gap-4">
        <Section title={t('details')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tc('name')} error={err('name')}>{(p) => <Input {...p} value={f.name} maxLength={120} disabled={dis} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={t('namePlaceholder')} data-testid="chain-name" />}</Field>
            <Field label={t('minSeverity')} hint={t('minSeverityHint')}>{(p) => <Select id={p.id} value={f.min_severity} disabled={dis} onValueChange={(v) => setF({ ...f, min_severity: v as Chain['min_severity'] })} options={SEVERITIES.map((s) => ({ value: s, label: ts(s) }))} className="w-full" />}</Field>
            <label className="flex items-start justify-between gap-3 text-[13px]"><span className="grid"><span className="font-medium">{t('repeat')}</span><span className="text-xs text-muted-foreground">{t('repeatHint')}</span></span><Switch checked={f.repeat_last_level} disabled={dis} onCheckedChange={(v) => setF({ ...f, repeat_last_level: v })} aria-label={t('repeat')} /></label>
            <label className="flex items-start justify-between gap-3 text-[13px]"><span className="grid"><span className="font-medium">{t('makeDefault')}</span><span className="text-xs text-muted-foreground">{t('makeDefaultHint')}</span></span><Switch checked={f.is_default} disabled={dis || initial.is_default} onCheckedChange={(v) => setF({ ...f, is_default: v })} aria-label={t('makeDefault')} /></label>
          </div>
        </Section>
        {err('levels') ? <p role="alert" className="text-xs text-destructive">{err('levels')}</p> : null}
        <ol className="grid gap-3" data-testid="chain-levels" aria-label={t('levels')}>
          {f.levels.map((l, i) => (
            <li key={i} className="relative grid gap-3 rounded-xl border border-border bg-surface p-4 shadow-card">
              <div className="flex flex-wrap items-center gap-2">
                <span className="grid size-7 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground tabular" aria-hidden>{i + 1}</span>
                <span className="text-[13px] font-semibold">{t('levelN', { n: i + 1 })}</span>
                <span className="ms-auto flex gap-1">
                  <IconButton label={t('moveUp', { n: i + 1 })} size="sm" variant="ghost" disabled={dis || i === 0} onClick={() => move(i, -1)}><ArrowUp /></IconButton>
                  <IconButton label={t('moveDown', { n: i + 1 })} size="sm" variant="ghost" disabled={dis || i === f.levels.length - 1} onClick={() => move(i, 1)}><ArrowDown /></IconButton>
                  <IconButton label={t('removeLevel', { n: i + 1 })} size="sm" variant="ghost" disabled={dis || f.levels.length === 1} onClick={() => setF({ ...f, levels: f.levels.filter((_, j) => j !== i) })}><Trash2 /></IconButton>
                </span>
              </div>
              <div className="grid gap-3 md:grid-cols-[10rem_1fr]">
                <Field label={t('after')} hint={i === 0 ? t('afterFirst') : undefined} error={err(`levels.${i}.after_s`)}>
                  {(p) => <Input {...p} type="number" min={0} max={1440} value={Math.round(l.after_s / 60 * 10) / 10} disabled={dis || i === 0} onChange={(e) => setLevel(i, { after_s: Math.max(0, Math.round(Number(e.target.value || 0) * 60)) })} trailing={<span className="text-xs text-muted-foreground">{t('min')}</span>} data-testid={`level-${i}-after`} />}
                </Field>
                <fieldset className="grid gap-1.5">
                  <legend className="mb-1 text-[13px] font-medium">{t('channelsLabel')}</legend>
                  <div className="flex flex-wrap gap-1.5">
                    {CHANNELS.map((c) => {
                      const on = l.channels.includes(c);
                      return <Button key={c} type="button" size="xs" variant={on ? 'secondary' : 'ghost'} aria-pressed={on} disabled={dis} onClick={() => setLevel(i, { channels: on ? l.channels.filter((x) => x !== c) : [...l.channels, c] })} className="[&_svg]:size-3.5">{CH_ICON[c]}{t(`channels.${c}`)}</Button>;
                    })}
                  </div>
                  {err(`levels.${i}.channels`) ? <span className="text-xs text-destructive">{err(`levels.${i}.channels`)}</span> : null}
                </fieldset>
              </div>
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-[13px] font-medium">{t('who')}</legend>
                <div className="flex flex-wrap gap-1.5">
                  {ROLES.map((r) => <TargetChip key={r} label={t(`roles.${r}`)} icon={<UserRound />} on={isOn(l, { role: r })} disabled={dis} onChange={(v) => toggleTarget(i, { role: r }, v)} />)}
                  <TargetChip label={t('support')} icon={<Headset />} on={isOn(l, { watchman_support: true })} disabled={dis} onChange={(v) => toggleTarget(i, { watchman_support: true }, v)} />
                </div>
                <div className="grid gap-1 sm:grid-cols-2">
                  {(members.data ?? []).slice(0, 12).map((m) => (
                    <label key={m.user_id} className="flex items-center gap-2 rounded-md px-1.5 py-1 text-[13px] hover:bg-surface-2">
                      <Checkbox checked={isOn(l, { user_id: m.user_id })} disabled={dis} onCheckedChange={(v) => toggleTarget(i, { user_id: m.user_id }, !!v)} aria-label={t('notifyPerson', { name: m.full_name ?? '', n: i + 1 })} />
                      <span className="truncate">{m.full_name}</span>
                      <span className="ms-auto text-[11px] text-faint">{m.role_key}{m.whatsapp_opted_out ? ` · ${t('optedOut')}` : ''}</span>
                    </label>
                  ))}
                </div>
                {err(`levels.${i}.targets`) ? <span className="text-xs text-destructive">{err(`levels.${i}.targets`)}</span> : null}
                {l.channels.includes('whatsapp') && l.targets.some((x) => x.user_id && members.data?.find((m) => m.user_id === x.user_id)?.whatsapp_opted_out) ? <p className="text-xs text-warning">{t('optOutWarn')}</p> : null}
              </fieldset>
            </li>
          ))}
        </ol>
        {f.levels.length < 5 && !dis ? <Button variant="secondary" onClick={() => setF({ ...f, levels: [...f.levels, { after_s: (f.levels.at(-1)?.after_s ?? 0) + 300, channels: ['voice'], targets: [{ role: 'owner' }] }] })} data-testid="add-level"><Plus aria-hidden />{t('addLevel')}</Button> : null}
      </div>
      <div className="grid content-start gap-4">
        <Section title={t('simulation')} description={t('simulationHint')} icon={<Clock />} testId="chain-simulation">
          <ol className="relative grid gap-3 border-s border-border ps-4">
            {f.levels.map((l, i) => (
              <li key={i} className="grid gap-0.5 text-[13px]">
                <span className="absolute -start-1.5 mt-1 size-3 rounded-full border-2 border-surface bg-primary" aria-hidden />
                <span className="text-xs font-medium tabular text-muted-foreground">{l.after_s === 0 ? t('immediately') : t('afterMin', { n: Math.round(l.after_s / 60 * 10) / 10 })}</span>
                <span>{l.targets.map(targetLabel).join(', ') || '—'}</span>
                <span className="text-xs text-muted-foreground">{l.channels.map((c) => t(`channels.${c}`)).join(' · ') || '—'}</span>
              </li>
            ))}
            {f.repeat_last_level ? <li className="text-xs text-muted-foreground">{t('repeatsEvery')}</li> : null}
          </ol>
          <p className="mt-3 text-[11px] text-faint">{t('stopsOnAck')}</p>
        </Section>
      </div>
    </div>
  );

  return (
    <>
      <BackLink href="/escalation-chains" label={t('title')} />
      <PageHeader title={policy ? initial.name : t('newTitle')} description={t('builderSubtitle')} meta={policy ? <Badge tone="outline" size="sm">v{policy.version ?? 1}</Badge> : undefined} />
      <AccessBanner reason={access.reason} />
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); reload?.(); }} /> : null}
      {policy ? (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mb-4"><TabsTrigger value="levels">{t('levels')}</TabsTrigger><TabsTrigger value="history">{tc('versions.title')}</TabsTrigger></TabsList>
          <TabsContent value="levels">{builder}</TabsContent>
          <TabsContent value="history"><VersionHistory entityType="escalation_policies" entityId={policy.id} canRollback={access.allowed} invalidate={[['escalation-policies']]} onRestored={() => reload?.()} rowTestId="chain-version" /></TabsContent>
        </Tabs>
      ) : builder}
      <div className="sticky bottom-0 z-10 mt-4 flex justify-end gap-2 border-t border-border bg-background/95 py-3 backdrop-blur">
        {policy ? <Button variant="ghost" disabled={!dirty} onClick={() => setF(initial)}>{tc('discard')}</Button> : <LinkButton href="/escalation-chains" variant="ghost">{tc('cancel')}</LinkButton>}
        <Button onClick={onSave} loading={save.isPending} disabled={dis || (!!policy && !dirty)} data-testid="chain-save">{policy ? tc('saveChanges') : t('create')}</Button>
      </div>
    </>
  );
}

function TargetChip({ label, icon, on, disabled, onChange }: { label: string; icon: React.ReactNode; on: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return <Button type="button" size="xs" variant={on ? 'secondary' : 'ghost'} aria-pressed={on} disabled={disabled} onClick={() => onChange(!on)} className="[&_svg]:size-3.5">{icon}{label}</Button>;
}


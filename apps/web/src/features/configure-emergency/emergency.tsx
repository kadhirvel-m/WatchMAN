'use client';
/**
 * Tenant emergency (v2): live active controls with countdown and call-chain status, action cards with typed
 * confirm (common ConfirmDialog: reason + auto-expiry + PANIC phrase), robbery-mode and drill status, and a
 * history grid with chart. Plus BL-10 robbery-mode setup (panic inputs, police contact, silent mode, live link)
 * and panic drills (schedule, step results, due dates).
 */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { BellOff, CalendarCheck, Megaphone, PauseCircle, PhoneCall, Plus, ShieldAlert, Siren, Timer, Trash2, TrendingUp, XCircle } from 'lucide-react';
import { del, post, put } from '@/lib/api/client';
import { EMERGENCY_ACTIONS, type Emergency, type EmergencyAction } from '@/lib/api/types';
import { ConfirmDialog as ReasonDialog } from '@/components/common/confirm-dialog';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { DonutChart, StackedBarChart } from '@/components/ds/charts';
import { Switch } from '@/components/ds/controls';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { cn } from '@/lib/utils';
import { useDrills, useEmergencies, useEmergencyConfig, useEmergencyHistory, useRecorders, useSiteList } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, isNotImplemented, KeyValues, LinkButton, Notice, PageSkeleton, SaveBar, Section, StatusBadge, useDuration, useNowMs, useWriteAccess } from '@/features/configure-shared/ui';
import type { Drill, EmergencyConfig } from '@/features/configure-shared/queries';

const ICONS: Record<EmergencyAction, typeof Siren> = { mute: BellOff, pause_analysis: PauseCircle, force_escalate: TrendingUp, lockdown: ShieldAlert, panic: Siren };
const DURATIONS: Record<EmergencyAction, number[]> = { mute: [15, 30, 60, 120, 240], pause_analysis: [15, 30, 60, 120, 240], force_escalate: [30, 60, 120], lockdown: [60, 120, 240, 480, 720], panic: [15, 30, 60] };
const known = (a: string): a is EmergencyAction => (EMERGENCY_ACTIONS as readonly string[]).includes(a);

/** Re-renders every second while mounted (live countdowns). */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

export const remaining = (until: string | null | undefined, now: number) => {
  const ms = Date.parse(until ?? '') - now;
  if (Number.isNaN(ms) || ms <= 0) return '0:00';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

// ---------------------------------------------------------------------------------------------------
// Tenant emergency
// ---------------------------------------------------------------------------------------------------
export function TenantEmergency() {
  const t = useTranslations('emergency');
  const tx = useTranslations('emergencyV2');
  const qc = useQueryClient();
  const { can } = useMe();
  const access = useWriteAccess('emergency:trigger');
  const sites = useSiteList();
  const active = useEmergencies();
  const config = useEmergencyConfig();
  const drills = useDrills();
  const [target, setTarget] = useState('tenant');
  const list = active.data ?? [];
  const now = useNow(list.length > 0);
  const siteName = (id: string | null | undefined) => sites.data?.find((s) => s.id === id)?.name ?? t('site');
  const scopeName = (e: Emergency) => (e.scope.type === 'global' ? t('global') : e.site_id || e.scope.site_id ? siteName(e.site_id ?? e.scope.site_id) : t('wholeBusiness'));
  const label = (a: string) => (known(a) ? t(`actions.${a}.label`) : a);
  const trigger = useMutation({
    mutationFn: ({ action, reason, durationMin }: { action: EmergencyAction; reason: string; durationMin: number }) =>
      post('/emergency', { body: { action, reason, duration_minutes: durationMin, scope: target === 'tenant' ? 'tenant' : 'site', ...(target === 'tenant' ? {} : { site_id: target }) } }),
    onSuccess: (s) => {
      qc.setQueryData<{ items: Emergency[] }>(['emergency', 'active'], (p) => ({ items: [s, ...(p?.items ?? [])] }));
      void qc.invalidateQueries({ queryKey: ['emergency'] });
      toast.success(t('activated', { action: label(s.action) }));
    },
  });
  const clear = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => del('/emergency/{id}', { params: { id }, query: { reason } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['emergency'] }); toast.success(t('cleared')); },
  });
  const canTrigger = access.allowed && can('emergency:trigger');
  const nextDrill = (drills.data ?? []).map((d) => d.next_due_at).filter(Boolean).sort()[0] ?? null;
  const lastDrill = [...(drills.data ?? [])].filter((d) => d.completed_at).sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''))[0];
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <AccessBanner reason={access.reason} />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <a href="/emergency/setup" className="rounded-xl border border-border bg-surface p-4 shadow-card hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring" data-testid="robbery-card">
          <p className="flex items-center gap-2 text-sm font-semibold"><Siren className="size-4 text-destructive" aria-hidden />{tx('robbery.title')}</p>
          {config.isPending ? <SkeletonRows rows={1} /> : config.data ? (
            <p className="mt-1 text-xs text-muted-foreground">{tx('robbery.status', { inputs: config.data.panic_inputs.length, mode: config.data.silent_mode ? tx('robbery.silent') : tx('robbery.audible') })} · {config.data.police_contact.station ? tx('robbery.police', { station: config.data.police_contact.station }) : tx('robbery.noPolice')}</p>
          ) : <p className="mt-1 text-xs text-muted-foreground">{tx('robbery.notSet')}</p>}
        </a>
        <a href="/emergency/drills" className="rounded-xl border border-border bg-surface p-4 shadow-card hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
          <p className="flex items-center gap-2 text-sm font-semibold"><CalendarCheck className="size-4 text-primary" aria-hidden />{tx('drills.title')}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {lastDrill ? tx('drills.last', { result: tx(`drillStatus.${lastDrill.status}`) }) : tx('drills.none')}
            {nextDrill ? <> · {tx('drills.next')} <Time value={nextDrill} mode="relative" /></> : null}
          </p>
        </a>
        <a href="/deterrence" className="rounded-xl border border-border bg-surface p-4 shadow-card hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring sm:col-span-2 lg:col-span-1">
          <p className="flex items-center gap-2 text-sm font-semibold"><Megaphone className="size-4 text-primary" aria-hidden />{tx('deterrence.title')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{tx('deterrence.desc')}</p>
        </a>
      </div>

      <Section title={t('active')} className="mb-5">
        {active.isPending ? <SkeletonRows rows={2} /> : active.error ? <ErrorState compact error={active.error} onRetry={() => void active.refetch()} /> : !list.length ? (
          <EmptyState compact title={t('noneActive')} description={t('noneActiveHint')} />
        ) : (
          <ul className="grid gap-2" data-testid="active-emergencies">
            {list.map((s) => {
              const Icon = known(s.action) ? ICONS[s.action] : Siren;
              const until = s.expires_at ?? s.until ?? null;
              return (
                <li key={s.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
                  <Icon className="size-5 text-destructive" aria-hidden />
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <p className="font-medium">
                      {label(s.action)} · <span className="text-muted-foreground">{scopeName(s)}</span>
                      {s.status === 'calling' ? <Badge tone="danger" className="ms-2">{t('calling')}</Badge> : null}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      “{s.reason ?? ''}” · {t('expires')} <Time value={until} mode="relative" />
                      {s.clips_requested ? ` · ${t('clipsRequested', { count: s.clips_requested })}` : ''}
                    </p>
                    {s.callees.length ? (
                      <ol className="mt-1 flex flex-wrap gap-2 text-xs" aria-label={t('callees')}>
                        {s.callees.map((c, i) => (
                          <li key={`${c.user_id ?? c.name}-${i}`}><Badge tone={c.status === 'answered' || c.status === 'delivered' ? 'success' : c.status === 'failed' || c.status === 'no_answer' ? 'danger' : 'neutral'}><PhoneCall className="size-3" aria-hidden />{c.name} · {t(`calleeStatus.${c.status}`)}</Badge></li>
                        ))}
                      </ol>
                    ) : null}
                  </div>
                  <span className="flex items-center gap-1 rounded-md bg-surface px-2 py-1 text-sm font-semibold tabular" aria-label={tx('timeLeft', { time: remaining(until, now) })} role="timer"><Timer className="size-3.5" aria-hidden />{remaining(until, now)}</span>
                  {canTrigger ? (
                    <ReasonDialog
                      trigger={<Button size="sm" variant="outline"><XCircle aria-hidden /> {t('clear')}</Button>}
                      title={t('clearTitle', { action: label(s.action) })}
                      confirmLabel={t('clear')}
                      requireReason
                      onConfirm={({ reason }) => clear.mutateAsync({ id: s.id, reason }).then(() => undefined)}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {canTrigger ? (
        <>
          <div className="mb-4 grid max-w-sm gap-1">
            <Field label={t('scope')}>{(p) => <Select id={p.id} value={target} onValueChange={setTarget} options={[{ value: 'tenant', label: t('wholeBusiness') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))]} className="w-full" />}</Field>
          </div>
          <ul className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {EMERGENCY_ACTIONS.map((a) => {
              const Icon = ICONS[a];
              const danger = a === 'panic' || a === 'lockdown';
              return (
                <li key={a} className={cn('flex flex-col gap-3 rounded-xl border bg-surface p-4 shadow-card', danger && 'border-destructive/40')}>
                  <div className="flex items-center gap-2">
                    <Icon className={cn('size-5', danger ? 'text-destructive' : 'text-primary')} aria-hidden />
                    <h2 className="font-semibold">{t(`actions.${a}.label`)}</h2>
                  </div>
                  <p className="flex-1 text-sm text-muted-foreground">{t(`actions.${a}.description`)}</p>
                  <ReasonDialog
                    trigger={<Button variant={danger ? 'destructive' : 'outline'} data-testid={`emergency-${a}`}>{t(`actions.${a}.cta`)}</Button>}
                    title={t('confirmTitle', { action: t(`actions.${a}.label`) })}
                    description={t(`actions.${a}.confirm`)}
                    confirmLabel={t(`actions.${a}.cta`)}
                    destructive={danger}
                    requireReason
                    durations={DURATIONS[a]}
                    {...(a === 'panic' ? { confirmPhrase: 'PANIC' } : {})}
                    onConfirm={({ reason, durationMin }) => trigger.mutateAsync({ action: a, reason, durationMin: durationMin ?? 60 }).then(() => undefined)}
                  />
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <Notice tone="info" className="mb-6">{t('readOnly')}</Notice>
      )}
      <EmergencyHistory siteName={siteName} />
      <p className="mt-4 text-xs text-muted-foreground">{t('auditNote')}</p>
    </>
  );
}

interface HistRow { id: string; action: string; scope: string; reason: string; started: string | null; ended: string | null; minutes: number; source: string }

function EmergencyHistory({ siteName }: { siteName: (id: string | null | undefined) => string }) {
  const t = useTranslations('emergency');
  const tx = useTranslations('emergencyV2');
  const tc = useTranslations('cfgCommon');
  const dur = useDuration();
  const q = useEmergencyHistory();
  const rows = useMemo<HistRow[]>(() => (q.data ?? []).filter((e) => e.status === 'ended' || e.ended_at).map((e) => {
    const s = Date.parse(e.started_at ?? e.created_at ?? ''); const f = Date.parse(e.ended_at ?? e.expires_at ?? '');
    return { id: e.id, action: e.action, scope: e.site_id ? siteName(e.site_id) : t('wholeBusiness'), reason: e.reason ?? '', started: e.started_at ?? e.created_at ?? null, ended: e.ended_at ?? null, minutes: Number.isNaN(s) || Number.isNaN(f) ? 0 : Math.max(0, Math.round((f - s) / 60_000)), source: e.source ?? 'web' };
  }), [q.data, siteName, t]);
  const h = useMemo(() => gridColumnHelper<HistRow>(), []);
  const columns = useMemo(() => [
    h.accessor('started', { id: 'started', cell: (c) => <Time value={c.getValue()} className="text-xs" /> }),
    h.accessor('action', { id: 'action', filterFn: 'inSet', cell: (c) => <span className="font-medium">{known(c.getValue()) ? t(`actions.${c.getValue() as EmergencyAction}.label`) : c.getValue()}</span> }),
    h.accessor('scope', { id: 'scope', filterFn: 'inSet' }),
    h.accessor('reason', { id: 'reason', cell: (c) => <span className="line-clamp-1 text-sm">{c.getValue()}</span> }),
    h.accessor('minutes', { id: 'minutes', cell: (c) => <span className="tabular text-xs">{dur(c.getValue() * 60)}</span> }),
    h.accessor('source', { id: 'source', filterFn: 'inSet', cell: (c) => <span className="text-xs">{tx.has(`source.${c.getValue()}`) ? tx(`source.${c.getValue()}`) : c.getValue()}</span> }),
  ], [h, t, tx, dur]);
  const info: Record<string, GridColumnInfo<HistRow>> = { started: { label: tx('started'), pinned: true }, action: { label: tx('action') }, scope: { label: t('scope') }, reason: { label: tc('reasonLabel') }, minutes: { label: tx('duration'), align: 'end' }, source: { label: tx('sourceCol') } };
  const donut = EMERGENCY_ACTIONS.map((a, i) => ({ key: a, label: t(`actions.${a}.label`), value: rows.filter((r) => r.action === a).length, color: a === 'panic' ? 'var(--chart-critical)' : `var(--chart-${i + 1})` }));
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div className="min-w-0">
        <h2 className="mb-2 text-sm font-semibold">{tx('history')}</h2>
        <DataGrid data={rows} columns={columns} info={info} getRowId={(r) => r.id} label={tx('history')} urlKey="emh" csvName="emergency-history" loading={q.isPending} error={q.error} onRetry={() => void q.refetch()} emptyTitle={tx('historyEmpty')} emptyDescription={tx('historyEmptyHint')}
          facets={[{ columnId: 'action', label: tx('action'), options: EMERGENCY_ACTIONS.map((a) => ({ value: a, label: t(`actions.${a}.label`) })) }]} />
      </div>
      <Section title={tx('byAction')}>
        <div className="flex flex-col items-center gap-3">
          <DonutChart data={donut} label={tx('byAction')} centerValue={rows.length} centerLabel={tx('uses')} loading={q.isPending} emptyText={tx('historyEmpty')} />
          <ul className="grid w-full gap-1 text-xs">{donut.filter((d) => d.value).map((d) => <li key={d.key} className="flex justify-between"><span className="flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full" style={{ background: d.color }} />{d.label}</span><span className="tabular">{d.value}</span></li>)}</ul>
        </div>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
// BL-10 robbery mode setup
// ---------------------------------------------------------------------------------------------------
export const INDIAN_MOBILE = /^(\+91[\s-]?)?[6-9]\d{9}$/;
export const robberySchema = z.object({
  silent_mode: z.boolean(),
  live_link_minutes: z.number({ error: 'liveRange' }).int('liveRange').min(5, 'liveRange').max(120, 'liveRange'),
  police_station: z.string().trim().max(120),
  police_phone: z.string().trim().refine((v) => v === '' || INDIAN_MOBILE.test(v.replace(/\s/g, '')) || /^0\d{2,4}[\s-]?\d{6,8}$/.test(v) || /^\+91[\s-]?[1-5]\d{1,3}[\s-]?\d{6,8}$/.test(v), 'phone'),
  panic_inputs: z.array(z.object({ id: z.string(), kind: z.enum(['dvr_alarm_in', 'wireless_button']), label: z.string().trim().min(2, 'label').max(60, 'label'), site_id: z.string().min(1, 'site'), recorder_id: z.string(), input: z.number().int().min(1).max(16).nullable() }))
    .superRefine((rows, ctx) => {
      rows.forEach((r, i) => {
        if (r.kind === 'dvr_alarm_in' && (!r.recorder_id || r.input === null)) ctx.addIssue({ code: 'custom', path: [i, 'input'], message: 'dvrInput' });
        if (r.kind === 'dvr_alarm_in' && rows.some((o, j) => j < i && o.kind === 'dvr_alarm_in' && o.recorder_id === r.recorder_id && o.input === r.input)) ctx.addIssue({ code: 'custom', path: [i, 'input'], message: 'dupInput' });
      });
    }),
});
export type RobberyForm = z.infer<typeof robberySchema>;
const toForm = (c: EmergencyConfig): RobberyForm => ({
  silent_mode: c.silent_mode, live_link_minutes: c.live_link_minutes, police_station: c.police_contact.station ?? '', police_phone: c.police_contact.phone ?? '',
  panic_inputs: c.panic_inputs.map((p) => ({ id: p.id, kind: p.kind, label: p.label, site_id: p.site_id, recorder_id: p.recorder_id ?? '', input: p.input ?? null })),
});

export function RobberyModeSetup() {
  const q = useEmergencyConfig();
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <RobberyEditor key={q.data.updated_at ?? ''} cfg={q.data} />;
}

function RobberyEditor({ cfg }: { cfg: EmergencyConfig }) {
  const t = useTranslations('robberyMode');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('emergency:trigger');
  const sites = useSiteList();
  const recorders = useRecorders();
  const initial = useMemo(() => toForm(cfg), [cfg]);
  const [v, setV] = useState<RobberyForm>(initial);
  const [confirming, setConfirming] = useState(false);
  const parsed = robberySchema.safeParse(v);
  const issues = parsed.success ? [] : parsed.error.issues;
  const issue = (...path: (string | number)[]) => { const i = issues.find((x) => path.every((p, k) => x.path[k] === p)); return i ? t(`errors.${i.message}`) : undefined; };
  const dirty = JSON.stringify(v) !== JSON.stringify(initial);
  const save = useMutation({
    mutationFn: () => put('/emergency/config', { body: {
      silent_mode: v.silent_mode, live_link_minutes: v.live_link_minutes, police_contact: { station: v.police_station, phone: v.police_phone },
      panic_inputs: v.panic_inputs.map((p) => ({ ...(p.id.startsWith('new-') ? {} : { id: p.id }), kind: p.kind, label: p.label.trim(), site_id: p.site_id, ...(p.kind === 'dvr_alarm_in' ? { recorder_id: p.recorder_id, input: p.input ?? 1 } : {}) })),
    } }),
    onSuccess: () => { toast.success(t('saved')); void qc.invalidateQueries({ queryKey: ['emergency', 'config'] }); },
    onError: (e) => toast.error(isNotImplemented(e) ? tc('notImplemented') : errMsg(e)),
  });
  const setInput = (i: number, p: Partial<RobberyForm['panic_inputs'][number]>) => setV((s) => ({ ...s, panic_inputs: s.panic_inputs.map((r, k) => (k === i ? { ...r, ...p } : r)) }));
  const dis = !access.allowed;
  return (
    <>
      <BackLink href="/emergency" label={t('back')} />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <AccessBanner reason={access.reason} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid gap-4">
          <Section title={t('inputs')} description={t('inputsHint')} actions={!dis ? <Button size="xs" variant="secondary" onClick={() => setV((s) => ({ ...s, panic_inputs: [...s.panic_inputs, { id: `new-${Date.now()}`, kind: 'wireless_button', label: '', site_id: sites.data?.[0]?.id ?? '', recorder_id: '', input: null }] }))} data-testid="add-panic-input"><Plus aria-hidden />{t('addInput')}</Button> : undefined} testId="panic-inputs">
            {!v.panic_inputs.length ? <EmptyState compact title={t('noInputs')} description={t('noInputsHint')} /> : (
              <ul className="grid gap-3">
                {v.panic_inputs.map((p, i) => {
                  const recs = (recorders.data ?? []).filter((r) => r.site_id === p.site_id);
                  const orig = cfg.panic_inputs.find((o) => o.id === p.id);
                  return (
                    <li key={p.id} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_1fr_auto] lg:items-end">
                      <Field label={t('label')} error={issue('panic_inputs', i, 'label')}>{(f) => <Input {...f} value={p.label} onChange={(e) => setInput(i, { label: e.target.value })} disabled={dis} placeholder={t('labelPlaceholder')} data-testid={`panic-label-${i}`} />}</Field>
                      <Field label={tc('site')}>{(f) => <Select id={f.id} value={p.site_id} onValueChange={(s) => setInput(i, { site_id: s, recorder_id: '' })} disabled={dis} options={(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))} className="w-full" />}</Field>
                      <Field label={t('kind')}>{(f) => <Select id={f.id} value={p.kind} onValueChange={(k) => setInput(i, { kind: k as 'dvr_alarm_in' | 'wireless_button' })} disabled={dis} options={[{ value: 'wireless_button', label: t('kinds.wireless_button') }, { value: 'dvr_alarm_in', label: t('kinds.dvr_alarm_in') }]} className="w-full" />}</Field>
                      {p.kind === 'dvr_alarm_in' ? (
                        <div className="grid grid-cols-[1fr_72px] gap-2">
                          <Field label={t('recorder')}>{(f) => <Select id={f.id} value={p.recorder_id || '__none'} onValueChange={(r) => setInput(i, { recorder_id: r === '__none' ? '' : r })} disabled={dis} options={[{ value: '__none', label: '—' }, ...recs.map((r) => ({ value: r.id ?? '', label: r.name ?? '' }))]} className="w-full" />}</Field>
                          <Field label={t('input')} error={issue('panic_inputs', i, 'input')}>{(f) => <Input {...f} type="number" min={1} max={16} value={p.input ?? ''} onChange={(e) => setInput(i, { input: e.target.value === '' ? null : Number(e.target.value) })} disabled={dis} />}</Field>
                        </div>
                      ) : <p className="self-center text-xs text-muted-foreground">{orig?.last_tested_at ? <>{t('lastTested')} <Time value={orig.last_tested_at} mode="relative" /></> : t('neverTested')}</p>}
                      {!dis ? <Button size="xs" variant="ghost" aria-label={t('removeInput', { name: p.label || String(i + 1) })} onClick={() => setV((s) => ({ ...s, panic_inputs: s.panic_inputs.filter((_, k) => k !== i) }))}><Trash2 aria-hidden /></Button> : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
          <Section title={t('behaviour')}>
            <div className="grid gap-4">
              <label className="flex items-start gap-3">
                <Switch checked={v.silent_mode} onCheckedChange={(s) => setV({ ...v, silent_mode: s })} disabled={dis} aria-label={t('silent')} className="mt-0.5" data-testid="silent-mode" />
                <span><span className="block text-sm font-medium">{t('silent')}</span><span className="block text-xs text-muted-foreground">{t('silentHint')}</span></span>
              </label>
              <Field label={t('liveLink')} hint={t('liveLinkHint')} error={issue('live_link_minutes')} className="max-w-xs">{(f) => <Input {...f} type="number" min={5} max={120} value={Number.isFinite(v.live_link_minutes) ? v.live_link_minutes : ''} onChange={(e) => setV({ ...v, live_link_minutes: e.target.value === '' ? Number.NaN : Number(e.target.value) })} disabled={dis} trailing={t('minUnit')} />}</Field>
            </div>
          </Section>
          <Section title={t('police')} description={t('policeHint')}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('station')}>{(f) => <Input {...f} value={v.police_station} onChange={(e) => setV({ ...v, police_station: e.target.value })} disabled={dis} placeholder={t('stationPlaceholder')} />}</Field>
              <Field label={t('phone')} hint={cfg.police_contact.verified ? t('verified') : t('unverified')} error={issue('police_phone')}>{(f) => <Input {...f} value={v.police_phone} onChange={(e) => setV({ ...v, police_phone: e.target.value })} disabled={dis} inputMode="tel" dir="ltr" placeholder="044 2434 1234" data-testid="police-phone" />}</Field>
            </div>
          </Section>
        </div>
        <aside className="grid content-start gap-4">
          <Section title={t('whatHappens')} testId="robbery-preview">
            <ol className="grid gap-2 text-sm">
              <li className="flex gap-2"><span className="tabular text-faint">1.</span>{t('flow.press')}</li>
              <li className="flex gap-2"><span className="tabular text-faint">2.</span>{v.silent_mode ? t('flow.silent') : t('flow.audible')}</li>
              <li className="flex gap-2"><span className="tabular text-faint">3.</span>{t('flow.call')}</li>
              <li className="flex gap-2"><span className="tabular text-faint">4.</span>{v.police_phone ? t('flow.police', { station: v.police_station || v.police_phone, min: Number.isFinite(v.live_link_minutes) ? v.live_link_minutes : '—' }) : t('flow.noPolice')}</li>
              <li className="flex gap-2"><span className="tabular text-faint">5.</span>{t('flow.clips')}</li>
            </ol>
          </Section>
          <KeyValues items={[{ label: t('inputs'), value: String(v.panic_inputs.length) }, { label: tc('updated'), value: <Time value={cfg.updated_at ?? null} mode="relative" /> }]} />
          <LinkButton href="/emergency/drills" variant="secondary"><CalendarCheck aria-hidden />{t('runDrill')}</LinkButton>
        </aside>
      </div>
      <SaveBar dirty={dirty} saving={save.isPending} disabled={dis || !parsed.success} onReset={() => setV(initial)} onSave={() => setConfirming(true)} />
      <ConfirmDialog open={confirming} onOpenChange={setConfirming} title={t('confirmTitle')} description={t('confirmDesc')} confirmLabel={tc('saveChanges')} confirmText="ROBBERY" tone="danger" onConfirm={() => save.mutateAsync().then(() => setConfirming(false))} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// Drills
// ---------------------------------------------------------------------------------------------------
interface DrillRow { id: string; site: string; siteId: string; scheduled: string; status: Drill['status']; passed: number; total: number; completed: string | null; next: string | null; drill: Drill }

export function PanicDrills() {
  const t = useTranslations('drills');
  const tc = useTranslations('cfgCommon');
  const access = useWriteAccess('emergency:trigger');
  const q = useDrills();
  const sites = useSiteList();
  const [open, setOpen] = useState<Drill | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const rows = useMemo<DrillRow[]>(() => (q.data ?? []).map((d) => ({ id: d.id, site: sites.data?.find((s) => s.id === d.site_id)?.name ?? '—', siteId: d.site_id, scheduled: d.scheduled_at, status: d.status, passed: d.steps.filter((s) => s.ok).length, total: d.steps.length, completed: d.completed_at ?? null, next: d.next_due_at ?? null, drill: d })), [q.data, sites.data]);
  const now = useNowMs();
  const overdue = (sites.data ?? []).filter((s) => !rows.some((r) => r.siteId === s.id && r.status === 'passed' && now - Date.parse(r.completed ?? '') < 31 * 86_400_000)).length;
  const latest = [...rows].filter((r) => r.completed).sort((a, b) => (b.completed ?? '').localeCompare(a.completed ?? ''))[0];
  const h = useMemo(() => gridColumnHelper<DrillRow>(), []);
  const columns = useMemo(() => [
    h.accessor('scheduled', { id: 'scheduled', cell: (c) => <Time value={c.getValue()} className="text-xs" /> }),
    h.accessor('site', { id: 'site', filterFn: 'inSet', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
    h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue() === 'passed' ? 'passed' : c.getValue()} label={t(`status.${c.getValue()}`)} size="sm" /> }),
    h.accessor('passed', { id: 'passed', cell: (c) => <span className="tabular text-xs">{t('stepsOk', { ok: c.getValue(), total: c.row.original.total })}</span> }),
    h.accessor('next', { id: 'next', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="date" className="text-xs" /> : <span className="text-xs text-faint">—</span>) }),
  ], [h, t]);
  const info: Record<string, GridColumnInfo<DrillRow>> = { scheduled: { label: t('when'), pinned: true }, site: { label: tc('site') }, status: { label: tc('status') }, passed: { label: t('steps') }, next: { label: t('nextDue'), align: 'end' } };
  const chart = (latest?.drill.steps ?? []).map((s) => ({ label: t.has(`step.${s.key}`) ? t(`step.${s.key}`) : s.key, latency: s.latency_s ?? 0 }));
  return (
    <>
      <BackLink href="/emergency" label={t('back')} />
      <PageHeader title={t('title')} description={t('subtitle')} actions={access.allowed ? <Button onClick={() => setScheduling(true)} data-testid="schedule-drill"><Plus aria-hidden />{t('schedule')}</Button> : undefined} />
      <AccessBanner reason={access.reason} />
      <Notice tone="info" className="mb-4">{t('safeNote')}</Notice>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.last')} value={latest ? t(`status.${latest.status}`) : '—'} loading={q.isPending} emphasis={latest?.status === 'failed' ? 'danger' : latest ? 'good' : undefined} />
        <Stat label={t('kpi.overdue')} value={overdue} hint={t('kpi.overdueHint')} loading={q.isPending || sites.isPending} emphasis={overdue ? 'warning' : undefined} />
        <Stat label={t('kpi.ownerCall')} value={(() => { const s = latest?.drill.steps.find((x) => x.key === 'owner_call'); return s?.latency_s != null ? tc('dur.s', { n: Math.round(s.latency_s) }) : '—'; })()} loading={q.isPending} />
        <Stat label={t('kpi.total')} value={rows.length} loading={q.isPending} />
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <DataGrid data={rows} columns={columns} info={info} getRowId={(r) => r.id} label={t('title')} urlKey="drill" csvName="panic-drills" loading={q.isPending} error={q.error} onRetry={() => void q.refetch()} emptyTitle={t('empty')} emptyDescription={t('emptyHint')} onRowClick={(r) => setOpen(r.drill)}
          facets={[{ columnId: 'status', label: tc('status'), options: (['scheduled', 'running', 'passed', 'failed'] as const).map((s) => ({ value: s, label: t(`status.${s}`) })) }]} />
        <Section title={t('latency')} description={latest ? t('latencyHint', { site: latest.site }) : undefined}>
          <StackedBarChart data={chart} label={t('latency')} height={180} loading={q.isPending} emptyText={t('empty')} series={[{ key: 'latency', label: t('seconds'), color: 'var(--chart-1)' }]} />
        </Section>
      </div>
      {open ? <DrillDialog drill={open} siteName={rows.find((r) => r.id === open.id)?.site ?? ''} onClose={() => setOpen(null)} /> : null}
      {scheduling ? <ScheduleDrillDialog onClose={() => setScheduling(false)} /> : null}
    </>
  );
}

function DrillDialog({ drill, siteName, onClose }: { drill: Drill; siteName: string; onClose: () => void }) {
  const t = useTranslations('drills');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('detailTitle', { site: siteName })} description={t(`status.${drill.status}`)} />
        <ol className="grid gap-2" data-testid="drill-steps">
          {drill.steps.map((s) => (
            <li key={s.key} className="flex items-start gap-3 rounded-lg border border-border p-3">
              <StatusBadge status={s.ok === true ? 'passed' : s.ok === false ? 'failed' : 'queued'} label={s.ok === true ? t('ok') : s.ok === false ? t('fail') : t('pending')} size="sm" />
              <div className="min-w-0 flex-1"><p className="text-sm font-medium">{t.has(`step.${s.key}`) ? t(`step.${s.key}`) : s.key}</p>{s.note ? <p className="text-xs text-muted-foreground">{s.note}</p> : null}</div>
              {s.latency_s != null ? <span className="tabular text-xs">{t('latencyS', { s: s.latency_s })}</span> : null}
            </li>
          ))}
        </ol>
      </DialogContent>
    </Dialog>
  );
}

function ScheduleDrillDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('drills');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const sites = useSiteList();
  const [site, setSite] = useState('');
  const [when, setWhen] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => post('/emergency/drills', { body: { site_id: site, ...(when ? { scheduled_at: new Date(when).toISOString() } : {}) } }),
    onSuccess: (d) => { toast.success(t(d.status === 'running' ? 'started' : 'scheduled')); void qc.invalidateQueries({ queryKey: ['emergency', 'drills'] }); onClose(); },
    onError: (e) => toast.error(isNotImplemented(e) ? tc('notImplemented') : errMsg(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('schedule')} description={t('scheduleHint')} />
        <form noValidate className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!site) return setErr(t('siteRequired')); if (when && Date.parse(when) < Date.now() - 60_000) return setErr(t('pastTime')); create.mutate(); }}>
          <Field label={tc('site')} error={err === t('siteRequired') ? err : undefined}>{(p) => <Select id={p.id} value={site || '__none'} onValueChange={(v) => { setSite(v === '__none' ? '' : v); setErr(null); }} options={[{ value: '__none', label: t('pickSite') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))]} className="w-full" />}</Field>
          <Field label={t('whenLabel')} hint={t('whenHint')} error={err === t('pastTime') ? err : undefined}>{(p) => <Input {...p} type="datetime-local" value={when} onChange={(e) => { setWhen(e.target.value); setErr(null); }} data-testid="drill-when" />}</Field>
          <DialogFooter><Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button><Button type="submit" loading={create.isPending} data-testid="drill-create">{when ? t('scheduleBtn') : t('runNow')}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

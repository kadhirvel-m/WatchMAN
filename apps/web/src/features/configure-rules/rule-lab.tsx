'use client';
/**
 * Rule lab: /rules/[id]/test — replay a rule with draft thresholds over recorded footage (pick a window from
 * the camera's 24 h recording timeline or a past alert), poll the job, see value-vs-threshold over time and
 * per-moment verdicts, then apply the thresholds. /rules/new — BL-11 prompt rules: describe in English or
 * Tamil → compile → review (explanation, schedule, cost, warnings) → preview on footage → enable in shadow.
 * /suppressions — BL-04 snoozes + BL-05 learned suppressions with revoke.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { BellOff, Brain, CircleCheck, FlaskConical, Play, ShieldOff, Wand2 } from 'lucide-react';
import { get, patch, post, del } from '@/lib/api/client';
import { SEVERITIES, type RuleDefinition } from '@/lib/api/types';
import { asRecord, bodyObject } from '@/lib/api/json';
import { formatPaise, localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { SeverityBadge, toSeverity } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { useCrumb } from '@/components/shell/shell-context';
import { EventTimelineStrip } from '@/components/wm/event-timeline-strip';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { AreaTrendChart } from '@/components/ds/charts';
import { Checkbox } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Progress, Stepper } from '@/components/ds/progress';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useCameraList, useRecordings, useRuleConfig, useRuleDefinition, useRuleDefinitions, useSiteList, useSnoozes, useSuppressions, type CompiledRule, type RuleTestJob } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, ifMatch, isConflict, isNotImplemented, LinkButton, PageSkeleton, Section, StatusBadge, useWriteAccess } from '@/features/configure-shared/ui';
import { defaultParams, ruleParams } from '@/features/rules/rule-schema';

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** The last `min` minutes as an ISO window (called from event handlers only). */
const lastWindow = (min: number) => { const to = Date.now(); return { from: iso(to - min * 60_000), to: iso(to) }; };

function useTestJob(jobId: string | null) {
  return useQuery({
    queryKey: ['rule-test', jobId],
    queryFn: () => get('/rules/test/{job_id}', { params: { job_id: jobId! } }),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data && (q.state.data.status === 'succeeded' || q.state.data.status === 'failed') ? false : 800),
  });
}

function TestResults({ job, rangeLabel }: { job: RuleTestJob; rangeLabel?: string }) {
  const t = useTranslations('ruleLab');
  const done = job.status === 'succeeded';
  const series = job.timeline.map((p) => ({ label: `${Math.round(p.offset_s)}s`, value: p.value ?? null, threshold: p.threshold ?? null }));
  return (
    <div className="grid gap-4" data-testid="test-results" aria-live="polite">
      <div className="grid gap-1">
        <div className="flex justify-between text-xs"><span>{t(`jobStatus.${job.status}`)}</span><span className="tabular">{Math.round(job.progress * 100)}%</span></div>
        <Progress value={job.progress * 100} label={t('progress')} tone={job.status === 'failed' ? 'danger' : done ? 'success' : 'brand'} />
      </div>
      {job.status === 'failed' ? <p role="alert" className="text-[13px] text-destructive">{job.error ?? t('failed')}</p> : null}
      <div className="grid grid-cols-3 gap-3">
        <Stat label={t('wouldFire')} value={job.summary.would_fire} emphasis={job.summary.would_fire ? 'warning' : 'good'} />
        <Stat label={t('suppressed')} value={job.summary.suppressed} />
        <Stat label={t('detections')} value={job.summary.detections} />
      </div>
      <AreaTrendChart data={series} series={[{ key: 'value', label: t('value'), color: 'var(--chart-1)' }, { key: 'threshold', label: t('threshold'), color: 'var(--chart-critical)' }]} label={t('chartLabel', { fired: job.summary.would_fire, range: rangeLabel ?? '' })} height={200} emptyText={t('noTimeline')} />
      {done ? (
        job.verdicts.length ? (
          <ol className="grid gap-1.5" data-testid="verdicts">
            {job.verdicts.map((v, i) => (
              <li key={i} className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-[13px]">
                <span className="w-14 tabular text-xs text-muted-foreground">+{Math.round(v.offset_s)} s</span>
                <SeverityBadge severity={v.severity} />
                <StatusBadge status={v.outcome === 'would_fire' ? 'warning' : 'paused'} label={t(`outcome.${v.outcome}`)} size="sm" />
              </li>
            ))}
          </ol>
        ) : <p className="text-[13px] text-muted-foreground">{t('noVerdicts')}</p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
// /rules/[id]/test
// ---------------------------------------------------------------------------------------------------
export function RuleTest({ id }: { id: string }) {
  const locale = useLocale();
  const t = useTranslations('ruleLab');
  const cfg = useRuleConfig(id);
  const def = useRuleDefinition(cfg.data?.rule_id ?? '');
  useCrumb(cfg.data ? t('crumb') : null);
  if (cfg.isPending || (cfg.data && def.isPending)) return <PageSkeleton />;
  if (cfg.error) return <ErrorState error={cfg.error} onRetry={() => void cfg.refetch()} />;
  if (!def.data) return <ErrorState error={def.error ?? new Error('rule')} onRetry={() => void def.refetch()} />;
  return <RuleTestInner config={cfg.data} def={def.data} name={localized(def.data.name, locale) || (def.data.id ?? '')} />;
}

function RuleTestInner({ config, def, name }: { config: NonNullable<ReturnType<typeof useRuleConfig>['data']>; def: RuleDefinition; name: string }) {
  const t = useTranslations('ruleLab');
  const tr = useTranslations('rules');
  const tc = useTranslations('cfgCommon');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const search = useSearchParams();
  const access = useWriteAccess('rules:write');
  const cams = useCameraList(config.site_id ?? undefined);
  const [camId, setCamId] = useState(search.get('camera') ?? config.camera_id ?? '');
  const camera = camId || cams.data?.[0]?.id || '';
  const [now] = useState(() => Date.now());
  const rec = useRecordings(camera, iso(now - 24 * HOUR), iso(now), !!camera);
  const [win, setWin] = useState<{ from: number; to: number } | null>(null);
  const [minutes, setMinutes] = useState(5);
  const params = ruleParams(def).filter(([, p]) => p.type === 'number' || p.type === 'integer');
  const current = { ...defaultParams(def), ...(asRecord(config.thresholds) as Record<string, number | string | boolean>) };
  const [draft, setDraft] = useState<Record<string, number | string | boolean>>(current);
  const [jobId, setJobId] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const job = useTestJob(jobId);
  const events = (rec.data?.events ?? []).map((e) => ({ id: e.id, at: e.at, severity: toSeverity(e.severity), label: e.rule_id, active: !!win && Date.parse(e.at) >= win.from && Date.parse(e.at) <= win.to }));
  const run = useMutation({
    mutationFn: () => {
      const w = win ?? { from: now - minutes * 60_000, to: now };
      return post('/rules/test', { body: { rule_id: def.id ?? '', camera_id: camera, from: iso(w.from), to: iso(w.to), thresholds: bodyObject(draft) } });
    },
    onSuccess: (r) => setJobId(r.job_id),
    onError: (e) => toast.error(isNotImplemented(e) ? tc('notImplemented') : errMsg(e)),
  });
  const apply = useMutation({
    mutationFn: () => patch('/rule-configs/{id}', { params: { id: config.id! }, headers: ifMatch(config.version), body: { thresholds: bodyObject({ ...asRecord(config.thresholds), ...draft }) } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['rule-configs'] }); toast.success(t('applied')); },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const changed = params.some(([k]) => draft[k] !== current[k]);
  const rangeLabel = win ? `${new Date(win.from).toLocaleTimeString(locale)}–${new Date(win.to).toLocaleTimeString(locale)}` : t('lastN', { n: minutes });
  return (
    <>
      <BackLink href={`/rules/${config.id}`} label={name} />
      <PageHeader title={t('title', { name })} description={t('subtitle')} />
      <AccessBanner reason={access.reason} />
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); void qc.invalidateQueries({ queryKey: ['rule-configs'] }); }} /> : null}
      <div className="grid gap-4 xl:grid-cols-[22rem_1fr]">
        <div className="grid content-start gap-4">
          <Section title={t('source')}>
            <div className="grid gap-3">
              <Field label={tc('camera')}>{(p) => <Select id={p.id} value={camera} onValueChange={(v) => { setCamId(v); setWin(null); }} options={(cams.data ?? []).map((c) => ({ value: c.id!, label: c.name ?? '' }))} className="w-full" />}</Field>
              <SegmentedControl value={String(minutes)} onValueChange={(v) => { setMinutes(Number(v)); setWin(null); }} label={t('window')} size="sm" options={['2', '5', '10'].map((m) => ({ value: m, label: t('lastN', { n: Number(m) }) }))} />
              {win ? <p className="text-xs text-info" data-testid="test-window">{t('chosenWindow', { range: rangeLabel })} <button type="button" className="underline" onClick={() => setWin(null)}>{tc('clearFilters')}</button></p> : null}
            </div>
          </Section>
          <Section title={t('draftThresholds')} description={t('draftHint')}>
            {!params.length ? <p className="text-xs text-muted-foreground">—</p> : (
              <div className="grid gap-3">
                {params.map(([k, p]) => (
                  <Field key={k} label={`${localized(p.title, locale)}${p.unit ? ` (${tr(`units.${p.unit}`)})` : ''}`} hint={draft[k] !== current[k] ? t('was', { v: String(current[k]) }) : undefined}>
                    {(fp) => <Input {...fp} type="number" min={p.minimum} max={p.maximum} step={p.type === 'integer' ? 1 : 'any'} value={String(draft[k] ?? '')} onChange={(e) => setDraft({ ...draft, [k]: e.target.value === '' ? '' : Number(e.target.value) })} data-testid={`draft-${k}`} />}
                  </Field>
                ))}
              </div>
            )}
          </Section>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => run.mutate()} loading={run.isPending || (!!job.data && job.data.status !== 'succeeded' && job.data.status !== 'failed')} disabled={!camera || !access.allowed} data-testid="run-test"><Play aria-hidden />{t('run')}</Button>
            {job.data?.status === 'succeeded' && changed ? <Button variant="secondary" onClick={() => apply.mutate()} loading={apply.isPending} disabled={!access.allowed} data-testid="apply-thresholds"><CircleCheck aria-hidden />{t('apply')}</Button> : null}
          </div>
        </div>
        <div className="grid content-start gap-4">
          <Section title={t('recording')} description={t('recordingHint')}>
            {rec.isPending ? <SkeletonRows rows={1} /> : rec.error ? <ErrorState compact error={rec.error} onRetry={() => void rec.refetch()} /> : (
              <div className="grid gap-2">
                <EventTimelineStrip events={events} from={now - 24 * HOUR} to={now} label={t('timelineLabel', { n: events.length })} onSelect={(eid) => { const ev = rec.data?.events.find((x) => x.id === eid); if (ev) { const at = Date.parse(ev.at); setWin({ from: at - 2 * 60_000, to: Math.min(now, at + 3 * 60_000) }); } }} />
                <p className="text-[11px] text-muted-foreground">{t('recSummary', { segments: rec.data?.segments.length ?? 0, gaps: rec.data?.gaps.length ?? 0, days: rec.data?.retention_days ?? 0 })}</p>
              </div>
            )}
          </Section>
          <Section title={t('results')} icon={<FlaskConical />}>
            {!jobId ? <EmptyState compact icon={<FlaskConical />} title={t('notRun')} description={t('notRunHint')} /> : job.isPending ? <SkeletonRows rows={3} /> : job.error ? <ErrorState compact error={job.error} onRetry={() => void job.refetch()} /> : <TestResults job={job.data} rangeLabel={rangeLabel} />}
          </Section>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// /rules/new — BL-11 prompt rules
// ---------------------------------------------------------------------------------------------------
const STEPS = ['describe', 'review', 'preview', 'enable'] as const;
const EXAMPLES = ['examples.e1', 'examples.e2', 'examples.e3'] as const;

/** Picks the closest built-in rule to preview a compiled prompt rule with (its detector + zone kind). */
export function baseRuleFor(defs: readonly RuleDefinition[], compiled: CompiledRule['rule']): RuleDefinition | undefined {
  const vehicle = compiled.trigger.classes.some((c) => ['truck', 'car', 'motorcycle', 'bus'].includes(c));
  const zk = compiled.trigger.zone_kind;
  const score = (d: RuleDefinition) => (zk && d.required_zone_kinds?.includes(zk) ? 2 : 0) + ((d.id ?? '').includes(vehicle ? 'vehicle' : 'loiter') || (d.id ?? '').includes(vehicle ? 'gate' : 'dwell') ? 1 : 0);
  return [...defs].filter((d) => !d.internal).sort((a, b) => score(b) - score(a))[0];
}

export function PromptRule() {
  const t = useTranslations('ruleLab');
  const tc = useTranslations('cfgCommon');
  const ts = useTranslations('severity');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('rules:write');
  const sites = useSiteList();
  const defs = useRuleDefinitions();
  const [step, setStep] = useState(0);
  const [prompt, setPrompt] = useState('');
  const [lang, setLang] = useState<'auto' | 'en' | 'ta'>('auto');
  const [siteId, setSiteId] = useState('');
  const site = siteId || sites.data?.[0]?.id || '';
  const cams = useCameraList(site || undefined);
  const [camIds, setCamIds] = useState<string[]>([]);
  const [compiled, setCompiled] = useState<CompiledRule | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [saveBlocked, setSaveBlocked] = useState(false);
  const job = useTestJob(jobId);
  const promptErr = prompt.trim().length > 0 && prompt.trim().length < 5 ? t('promptShort') : prompt.length > 1000 ? t('promptLong') : null;
  const L = (v: { en: string; ta?: string } | undefined) => (v ? (locale === 'ta' && v.ta ? v.ta : v.en) : '');

  const compile = useMutation({
    mutationFn: () => post('/rules/compile', { body: { prompt: prompt.trim(), language: lang, site_id: site, ...(camIds.length ? { camera_ids: camIds } : {}) } }),
    onSuccess: (r) => { setCompiled(r); setStep(1); },
    onError: (e) => toast.error(isNotImplemented(e) ? tc('notImplemented') : errMsg(e)),
  });
  const base = compiled && defs.data ? baseRuleFor(defs.data, compiled.rule) : undefined;
  const preview = useMutation({
    mutationFn: () => {
      const cam = camIds[0] ?? cams.data?.[0]?.id ?? '';
      return post('/rules/test', { body: { rule_id: base?.id ?? '', camera_id: cam, ...lastWindow(5) } });
    },
    onSuccess: (r) => setJobId(r.job_id),
    onError: (e) => toast.error(errMsg(e)),
  });
  const enable = useMutation({
    mutationFn: () => {
      const slug = (compiled!.rule.name.en || 'custom').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'custom';
      return post('/rule-configs', { body: { rule_id: `platform.prompt.${slug}`, site_id: site, enabled: true, shadow: true, severity: compiled!.rule.severity, cooldown_s: compiled!.rule.cooldown_s, thresholds: bodyObject({ prompt: prompt.trim(), compiled: compiled!.rule }), verification_policy: { mode: 'vlm', min_score: 0.6, frames: 6 } } });
    },
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: ['rule-configs'] }); toast.success(t('enabled')); router.push(`/rules/${c.id}`); },
    onError: (e) => {
      // Saving compiled prompt rules needs a gateway op that is not in the contract yet (unknown rule_id → 422/404).
      if (isNotImplemented(e) || (e instanceof Error && 'status' in e && [400, 404, 422].includes((e as { status: number }).status))) setSaveBlocked(true);
      else toast.error(errMsg(e));
    },
  });

  return (
    <>
      <BackLink href="/rules" label={t('backRules')} />
      <PageHeader title={t('promptTitle')} description={t('promptSubtitle')} />
      <AccessBanner reason={access.reason} />
      <Stepper steps={STEPS.map((s) => ({ id: s, label: t(`steps.${s}`) }))} current={step} label={t('stepsLabel')} />
      <div className="mt-4 grid max-w-3xl gap-4">
        {step === 0 ? (
          <Section title={t('steps.describe')} icon={<Wand2 />}>
            <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); if (!promptErr && prompt.trim().length >= 5) compile.mutate(); }}>
              <Field label={t('prompt')} hint={t('promptHint')} error={promptErr ?? undefined}>{(p) => <Textarea {...p} rows={4} value={prompt} maxLength={1000} onChange={(e) => setPrompt(e.target.value)} placeholder={t('promptPlaceholder')} data-testid="prompt-input" />}</Field>
              <div className="flex flex-wrap gap-1.5" aria-label={t('examplesLabel')}>
                {EXAMPLES.map((k) => <Button key={k} type="button" size="xs" variant="ghost" onClick={() => setPrompt(t(k))}>{t(k)}</Button>)}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={tc('site')}>{(p) => <Select id={p.id} value={site} onValueChange={(v) => { setSiteId(v); setCamIds([]); }} options={(sites.data ?? []).map((s) => ({ value: s.id!, label: s.name ?? '' }))} className="w-full" />}</Field>
                <Field label={t('language')}>{(p) => <Select id={p.id} value={lang} onValueChange={(v) => setLang(v as typeof lang)} options={[{ value: 'auto', label: t('langAuto') }, { value: 'en', label: 'English' }, { value: 'ta', label: 'தமிழ்' }]} className="w-full" />}</Field>
              </div>
              <fieldset className="grid gap-1.5 sm:grid-cols-2">
                <legend className="mb-1 text-[13px] font-medium">{t('cameras')}</legend>
                {(cams.data ?? []).map((c) => (
                  <label key={c.id} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-2 text-[13px]">
                    <Checkbox checked={camIds.includes(c.id!)} onCheckedChange={(v) => setCamIds(v ? [...camIds, c.id!] : camIds.filter((x) => x !== c.id))} aria-label={c.name ?? ''} />{c.name}
                  </label>
                ))}
              </fieldset>
              <div className="flex justify-end"><Button type="submit" loading={compile.isPending} disabled={!access.allowed || prompt.trim().length < 5 || !!promptErr} data-testid="compile"><Brain aria-hidden />{t('compile')}</Button></div>
            </form>
          </Section>
        ) : null}
        {step >= 1 && compiled ? (
          <Section title={L(compiled.rule.name)} description={L(compiled.explanation)} icon={<Brain />} testId="compiled">
            <div className="grid gap-3 text-[13px] sm:grid-cols-2">
              <div className="grid gap-1"><span className="text-xs text-muted-foreground">{t('detector')}</span><span>{compiled.rule.trigger.detector} · {compiled.rule.trigger.classes.join(', ')}{compiled.rule.trigger.zone_kind ? ` · ${compiled.rule.trigger.zone_kind}` : ''}{compiled.rule.trigger.min_duration_s ? ` · ≥ ${Math.round(compiled.rule.trigger.min_duration_s / 60)} min` : ''}</span></div>
              <div className="grid gap-1"><span className="text-xs text-muted-foreground">{t('when')}</span><span>{t(`schedule.${compiled.rule.schedule.kind}`)}{compiled.rule.schedule.windows.length ? ` (${compiled.rule.schedule.windows.join(', ')})` : ''}</span></div>
              <div className="grid gap-1"><span className="text-xs text-muted-foreground">{t('severity')}</span><span><SeverityBadge severity={compiled.rule.severity} /></span></div>
              <div className="grid gap-1"><span className="text-xs text-muted-foreground">{t('cost')}</span><span className="tabular" data-testid="compiled-cost">{t('perDay', { cost: formatPaise(compiled.estimated_daily_cost_paise) })}</span></div>
              <div className="grid gap-1 sm:col-span-2"><span className="text-xs text-muted-foreground">{t('vlmQuestion')}</span><span className="rounded-md bg-surface-2 p-2 text-xs">{L(compiled.rule.vlm_question)}</span></div>
            </div>
            {compiled.warnings.length ? <ul className="mt-3 grid gap-1 text-xs text-warning" role="alert">{compiled.warnings.map((w, i) => <li key={i}>⚠ {L(w)}</li>)}</ul> : null}
            {step === 1 ? <div className="mt-4 flex justify-between gap-2"><Button variant="ghost" onClick={() => setStep(0)}>{t('edit')}</Button><Button onClick={() => setStep(2)} data-testid="to-preview">{tc('next')}</Button></div> : null}
          </Section>
        ) : null}
        {step >= 2 && compiled ? (
          <Section title={t('steps.preview')} description={t('previewHint', { base: base ? localized(base.name, locale) : '—' })} icon={<FlaskConical />}>
            {!jobId ? <Button onClick={() => preview.mutate()} loading={preview.isPending} disabled={!base} data-testid="run-preview"><Play aria-hidden />{t('runPreview')}</Button> : job.data ? <TestResults job={job.data} rangeLabel={t('lastN', { n: 5 })} /> : <SkeletonRows rows={2} />}
            {step === 2 ? <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setStep(3)}>{t('skipPreview')}</Button>{job.data?.status === 'succeeded' ? <Button onClick={() => setStep(3)}>{tc('next')}</Button> : null}</div> : null}
          </Section>
        ) : null}
        {step >= 3 && compiled ? (
          <Section title={t('steps.enable')} description={t('enableHint', { hours: compiled.shadow_hours })}>
            {saveBlocked ? <div role="status" className="mb-3 rounded-lg border border-border bg-surface-2 p-3 text-[13px] text-muted-foreground" data-testid="prompt-save-blocked">{t('saveBlocked')}</div> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" onClick={() => { setStep(0); setCompiled(null); setJobId(null); setSaveBlocked(false); }}>{t('startOver')}</Button>
              <Button onClick={() => enable.mutate()} loading={enable.isPending} disabled={!access.allowed || saveBlocked} data-testid="enable-shadow"><CircleCheck aria-hidden />{t('enableShadow')}</Button>
            </div>
          </Section>
        ) : null}
        <p className="text-[11px] text-faint">{t('severityNote', { list: SEVERITIES.map((s) => ts(s)).join(' · ') })}</p>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// /suppressions — BL-04 snoozes + BL-05 learned suppressions
// ---------------------------------------------------------------------------------------------------
interface SRow { id: string; camera: string; cameraId: string; rule: string; cls: string; source: string; status: string; count: number; created: string; expires: string }

export function SuppressionsView() {
  const t = useTranslations('ruleLab.supp');
  const tc = useTranslations('cfgCommon');
  const ts = useTranslations('cameraSetup');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const [tab, setTab] = useState<'suppressions' | 'snoozes'>('suppressions');
  const supp = useSuppressions();
  const snoozes = useSnoozes();
  const cams = useCameraList();
  const camName = (id: string | null | undefined) => cams.data?.find((c) => c.id === id)?.name ?? '—';
  const rows = useMemo<SRow[]>(() => (supp.data ?? []).map((s) => ({ id: s.id, camera: camName(s.camera_id), cameraId: s.camera_id, rule: s.rule_id, cls: s.class, source: s.source, status: s.status, count: s.suppressed_count, created: s.created_at, expires: s.expires_at })), [supp.data, cams.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const revoke = useMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((id) => del('/suppressions/{id}', { params: { id } }))),
    onSuccess: (_r, ids) => { void qc.invalidateQueries({ queryKey: ['suppressions'] }); toast.success(t('revoked', { count: ids.length })); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const endSnooze = useMutation({
    mutationFn: (id: string) => del('/snoozes/{id}', { params: { id } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['snoozes'] }); toast.success(ts('snoozeCancelled')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const h = useMemo(() => gridColumnHelper<SRow>(), []);
  const columns = useMemo(() => [
    h.accessor('camera', { id: 'camera', filterFn: 'inSet', cell: (c) => <Link href={`/cameras/${c.row.original.cameraId}`} className="font-medium hover:underline">{c.getValue()}</Link> }),
    h.accessor('rule', { id: 'rule', cell: (c) => <span className="text-xs">{c.getValue()}</span> }),
    h.accessor('cls', { id: 'cls', cell: (c) => <Badge tone="outline" size="sm">{c.getValue()}</Badge> }),
    h.accessor('source', { id: 'source', filterFn: 'inSet', cell: (c) => t(`source.${c.getValue()}`) }),
    h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue() === 'active' ? 'ok' : 'paused'} label={t(`status.${c.getValue()}`)} size="sm" /> }),
    h.accessor('count', { id: 'count', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
    h.accessor('expires', { id: 'expires', cell: (c) => <Time value={c.getValue()} mode="relative" className="text-xs" /> }),
    h.display({ id: 'actions', cell: (c) => (c.row.original.status === 'active' && can('rules:write') ? (
      <ConfirmDialog trigger={<Button size="xs" variant="ghost" data-testid="revoke">{t('revoke')}</Button>} title={t('revokeTitle')} description={t('revokeDesc', { camera: c.row.original.camera })} confirmLabel={t('revoke')} onConfirm={() => revoke.mutateAsync([c.row.original.id])} />
    ) : null) }),
  ], [h, t, can, revoke]);
  const info: Record<string, GridColumnInfo<SRow>> = { camera: { label: tc('camera'), pinned: true }, rule: { label: t('rule') }, cls: { label: t('class') }, source: { label: t('sourceLabel') }, status: { label: tc('status') }, count: { label: t('count'), align: 'end' }, expires: { label: t('expires'), align: 'end' }, actions: { label: tc('actions'), align: 'end', csv: () => '' } };
  const active = rows.filter((r) => r.status === 'active');
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={<LinkButton href="/rules" variant="ghost">{t('rules')}</LinkButton>} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpiActive')} value={active.length} icon={<ShieldOff />} loading={supp.isPending} />
        <Stat label={t('kpiSaved')} value={active.reduce((a, r) => a + r.count, 0)} loading={supp.isPending} hint={t('kpiSavedHint')} emphasis="good" />
        <Stat label={t('kpiSnoozes')} value={snoozes.data?.length ?? 0} icon={<BellOff />} loading={snoozes.isPending} />
        <Stat label={t('kpiWhatsapp')} value={(snoozes.data ?? []).filter((s) => s.channel === 'whatsapp').length} loading={snoozes.isPending} />
      </div>
      <SegmentedControl value={tab} onValueChange={setTab} label={t('title')} className="mb-3" options={[{ value: 'suppressions', label: t('tabSupp') }, { value: 'snoozes', label: t('tabSnoozes') }]} />
      {tab === 'suppressions' ? (
        supp.error && isNotImplemented(supp.error) ? <div role="status" className="rounded-lg border border-border bg-surface-2 p-3 text-[13px] text-muted-foreground">{tc('notImplemented')}</div> : (
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.id}
            label={t('tabSupp')}
            urlKey="supp"
            csvName="suppressions"
            loading={supp.isPending}
            error={supp.error}
            onRetry={() => void supp.refetch()}
            emptyTitle={t('empty')}
            emptyDescription={t('emptyHint')}
            facets={[
              { columnId: 'status', label: tc('status'), options: ['active', 'expired', 'revoked'].map((s) => ({ value: s, label: t(`status.${s}`) })) },
              { columnId: 'source', label: t('sourceLabel'), options: ['alert_feedback', 'tuner', 'manual'].map((s) => ({ value: s, label: t(`source.${s}`) })) },
              { columnId: 'camera', label: tc('camera'), options: [...new Set(rows.map((r) => r.camera))].map((c) => ({ value: c, label: c })) },
            ]}
            bulkActions={can('rules:write') ? (sel, clear) => <Button size="sm" variant="secondary" loading={revoke.isPending} onClick={() => revoke.mutate(sel.filter((r) => r.status === 'active').map((r) => r.id), { onSuccess: clear })}>{t('revoke')}</Button> : undefined}
          />
        )
      ) : snoozes.isPending ? <SkeletonRows rows={4} /> : snoozes.error ? <ErrorState error={snoozes.error} onRetry={() => void snoozes.refetch()} /> : !snoozes.data.length ? <EmptyState icon={<BellOff />} title={ts('noSnoozes')} description={ts('noSnoozesHint')} /> : (
        <ul className="grid gap-2" data-testid="snooze-list">
          {snoozes.data.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface p-3 text-[13px]">
              <span className="grid min-w-0 flex-1"><span className="font-medium">{camName(s.camera_id)}{s.rule_id ? ` · ${s.rule_id}` : ''}</span><span className="text-xs text-muted-foreground">{ts('snoozeBy', { name: s.set_by_name ?? '—', channel: ts(`channels.${s.channel}`) })}</span></span>
              <Badge tone="info" size="sm">{ts('until')} <Time value={s.expires_at} mode="time" /></Badge>
              {can('alerts:ack') ? <Button size="xs" variant="secondary" onClick={() => endSnooze.mutate(s.id)}>{ts('cancelSnooze')}</Button> : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}


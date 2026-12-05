'use client';
/**
 * Rule packs v2: /rules (packs × site with toggles, shadow mode, bulk on/off, CSV), /cameras/[id]/rules
 * (rules that suit this camera, zone readiness, placement and image-quality gates — BL-20/BL-36),
 * /rules/[id] threshold editor (rule config: zod-validated thresholds with sliders, severity, verification,
 * schedule, escalation chain, cooldown, shadow; If-Match + 412; P13 version history with restore).
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CircleAlert, FlaskConical, Layers, Plus, Power, PowerOff, ShieldCheck, Wand2 } from 'lucide-react';
import { patch, post } from '@/lib/api/client';
import { SEVERITIES, type RuleConfig, type RuleDefinition } from '@/lib/api/types';
import { asRecord, bodyObject } from '@/lib/api/json';
import { localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { SeverityBadge } from '@/components/common/badges';
import { useCrumb } from '@/components/shell/shell-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Checkbox, Slider, Switch } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useCamera, useEscalationPolicies, usePlacement, useQuality, useRuleConfig, useRuleConfigs, useRuleDefinition, useRuleDefinitions, useSchedules, useSiteList, useZones } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, ifMatch, isConflict, LinkButton, PageSkeleton, Section, StatusBadge, useUrlTab, useWriteAccess } from '@/features/configure-shared/ui';
import { VersionHistory } from '@/features/configure-shared/versions';
import { buildParamsSchema, defaultParams, requiresVerification, ruleParams, type Thresholds } from '@/features/rules/rule-schema';

export type RuleRowStatus = 'on' | 'shadow' | 'off' | 'not_set';
export function ruleStatus(c: RuleConfig | undefined): RuleRowStatus {
  if (!c) return 'not_set';
  if (!c.enabled) return 'off';
  return c.shadow ? 'shadow' : 'on';
}

function useSiteChoice() {
  const sites = useSiteList();
  const [siteId, setSiteId] = useState('');
  return { sites, site: siteId || sites.data?.[0]?.id || '', setSiteId };
}

// ---------------------------------------------------------------------------------------------------
// /rules
// ---------------------------------------------------------------------------------------------------
interface Row { id: string; def: RuleDefinition; config: RuleConfig | undefined; name: string; pack: string; status: RuleRowStatus; severity: string; scope: string; version: number | null }

export function RulePacksV2() {
  const t = useTranslations('rulePacks');
  const tr = useTranslations('rules');
  const tc = useTranslations('cfgCommon');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { activeTenant } = useMe();
  const access = useWriteAccess('rules:write');
  const { sites, site, setSiteId } = useSiteChoice();
  const defs = useRuleDefinitions();
  const configs = useRuleConfigs({ site_id: site });
  const cams = useMemo(() => new Map<string, string>(), []);
  const rows = useMemo<Row[]>(() => {
    const vertical = activeTenant?.vertical;
    const list = (defs.data ?? []).filter((d) => !d.internal && (d.vertical === 'platform' || !vertical || d.vertical === vertical));
    const out: Row[] = [];
    for (const d of list) {
      const cfgs = (configs.data ?? []).filter((c) => c.rule_id === d.id);
      const name = localized(d.name, locale) || (d.id ?? '');
      const pack = d.pack ?? 'other';
      if (!cfgs.length) out.push({ id: `def:${d.id}`, def: d, config: undefined, name, pack, status: 'not_set', severity: d.default_severity ?? 'medium', scope: t('siteWide'), version: null });
      for (const c of cfgs) out.push({ id: c.id ?? '', def: d, config: c, name, pack, status: ruleStatus(c), severity: c.severity ?? d.default_severity ?? 'medium', scope: c.camera_id ? cams.get(c.camera_id) ?? t('oneCamera') : t('siteWide'), version: c.version ?? null });
    }
    return out;
  }, [defs.data, configs.data, activeTenant?.vertical, locale, t, cams]);
  const n = (s: RuleRowStatus) => rows.filter((r) => r.status === s).length;

  const setUp = useMutation({
    mutationFn: (d: RuleDefinition) => post('/rule-configs', { body: { rule_id: d.id ?? '', site_id: site, enabled: true, shadow: true, thresholds: bodyObject(defaultParams(d)) } }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ['rule-configs'] });
      toast.success(t('setUpDone'));
      router.push(`/rules/${c.id}`);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const toggle = useMutation({
    mutationFn: ({ c, enabled }: { c: RuleConfig; enabled: boolean }) => patch('/rule-configs/{id}', { params: { id: c.id! }, headers: ifMatch(c.version), body: { enabled } }),
    onMutate: async ({ c, enabled }) => {
      const key = ['rule-configs', { site_id: site }];
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData(key);
      qc.setQueryData(key, (old: RuleConfig[] | undefined) => old?.map((x) => (x.id === c.id ? { ...x, enabled } : x)));
      return { prev, key };
    },
    onSuccess: (_r, v) => toast.success(v.enabled ? t('turnedOn') : t('turnedOff'), { action: { label: tc('undo'), onClick: () => undo.mutate({ id: v.c.id!, enabled: !v.enabled }) } }),
    onError: (e, _v, ctx) => {
      if (ctx) qc.setQueryData(ctx.key, ctx.prev);
      toast.error(isConflict(e) ? tr('conflict') : errMsg(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['rule-configs'] }),
  });
  const undo = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => patch('/rule-configs/{id}', { params: { id }, body: { enabled } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['rule-configs'] }); toast.success(tc('undoDone')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const bulk = useMutation({
    mutationFn: async ({ sel, body }: { sel: Row[]; body: { enabled?: boolean; shadow?: boolean } }) => {
      let ok = 0;
      for (const r of sel) {
        if (!r.config) continue;
        try { await patch('/rule-configs/{id}', { params: { id: r.config.id! }, headers: ifMatch(r.config.version), body }); ok++; } catch { /* counted below */ }
      }
      return { ok, total: sel.filter((r) => r.config).length };
    },
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['rule-configs'] }); (r.ok === r.total ? toast.success : toast.error)(t('bulkDone', { ok: r.ok, total: r.total })); },
  });

  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => (
      <span className="grid min-w-0">
        {c.row.original.config ? <Link href={`/rules/${c.row.original.config.id}`} className="truncate font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link> : <span className="truncate font-medium">{c.getValue()}</span>}
        <span className="truncate text-[11px] text-faint">{c.row.original.def.id}</span>
      </span>
    ) }),
    h.accessor('pack', { id: 'pack', filterFn: 'inSet', cell: (c) => (tr.has(`packs.${c.getValue()}`) ? tr(`packs.${c.getValue()}`) : c.getValue()) }),
    h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue() === 'on' ? 'ok' : c.getValue() === 'shadow' ? 'info' : c.getValue() === 'off' ? 'paused' : 'unknown'} label={t(`status.${c.getValue()}`)} size="sm" /> }),
    h.accessor('severity', { id: 'severity', filterFn: 'inSet', cell: (c) => <SeverityBadge severity={c.getValue()} /> }),
    h.accessor('scope', { id: 'scope' }),
    h.display({ id: 'actions', cell: (c) => {
      const r = c.row.original;
      if (!r.config) return access.allowed ? <Button size="xs" variant="secondary" loading={setUp.isPending && setUp.variables?.id === r.def.id} onClick={(e) => { e.stopPropagation(); setUp.mutate(r.def); }} data-testid="rule-setup">{tr('setUp')}</Button> : null;
      return <Switch checked={!!r.config.enabled} disabled={!access.allowed} onClick={(e) => e.stopPropagation()} onCheckedChange={(v) => toggle.mutate({ c: r.config!, enabled: v })} aria-label={tr('enableRule', { name: r.name })} data-testid="rule-toggle" />;
    } }),
  ], [h, t, tr, access.allowed, setUp, toggle]);
  const info: Record<string, GridColumnInfo<Row>> = { name: { label: t('cols.rule'), pinned: true }, pack: { label: t('cols.pack') }, status: { label: tc('status') }, severity: { label: tr('severity') }, scope: { label: t('cols.scope') }, actions: { label: tc('actions'), align: 'end', csv: () => '' } };

  return (
    <>
      <PageHeader
        title={tr('title')}
        description={tr('subtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Select label={tr('site')} value={site} onValueChange={setSiteId} options={(sites.data ?? []).map((s) => ({ value: s.id!, label: s.name ?? '' }))} size="sm" className="min-w-40" />
            <LinkButton href="/suppressions" variant="ghost">{t('suppressions')}</LinkButton>
            {access.allowed ? <LinkButton href="/rules/new" variant="primary" size="md" data-testid="new-prompt-rule"><Wand2 aria-hidden />{t('newFromPrompt')}</LinkButton> : null}
          </div>
        }
      />
      <AccessBanner reason={access.reason} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('status.on')} value={n('on')} icon={<ShieldCheck />} loading={configs.isPending} emphasis="good" />
        <Stat label={t('status.shadow')} value={n('shadow')} icon={<Layers />} loading={configs.isPending} hint={t('shadowHint')} />
        <Stat label={t('status.off')} value={n('off')} icon={<PowerOff />} loading={configs.isPending} />
        <Stat label={t('status.not_set')} value={n('not_set')} icon={<Plus />} loading={defs.isPending} />
      </div>
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={tr('title')}
        urlKey="rules"
        csvName="rule-packs"
        loading={defs.isPending || configs.isPending}
        error={defs.error ?? configs.error}
        onRetry={() => { void defs.refetch(); void configs.refetch(); }}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        searchPlaceholder={t('search')}
        onRowClick={(r) => (r.config ? router.push(`/rules/${r.config.id}`) : undefined)}
        facets={[
          { columnId: 'pack', label: t('cols.pack'), options: [...new Set(rows.map((r) => r.pack))].map((p) => ({ value: p, label: tr.has(`packs.${p}`) ? tr(`packs.${p}`) : p })) },
          { columnId: 'status', label: tc('status'), options: (['on', 'shadow', 'off', 'not_set'] as const).map((s) => ({ value: s, label: t(`status.${s}`) })) },
          { columnId: 'severity', label: tr('severity'), options: SEVERITIES.map((s) => ({ value: s, label: s })) },
        ]}
        bulkActions={access.allowed ? (sel, clear) => (
          <>
            <Button size="sm" variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ sel, body: { enabled: true } }, { onSuccess: clear })}><Power aria-hidden />{t('bulkOn')}</Button>
            <Button size="sm" variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ sel, body: { enabled: false } }, { onSuccess: clear })}><PowerOff aria-hidden />{t('bulkOff')}</Button>
            <Button size="sm" variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ sel, body: { shadow: true } }, { onSuccess: clear })}><Layers aria-hidden />{t('bulkShadow')}</Button>
            <Button size="sm" variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ sel, body: { shadow: false } }, { onSuccess: clear })}><ShieldCheck aria-hidden />{t('bulkLive')}</Button>
          </>
        ) : undefined}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// /cameras/[id]/rules
// ---------------------------------------------------------------------------------------------------
export function CameraRules({ id }: { id: string }) {
  const t = useTranslations('rulePacks');
  const tr = useTranslations('rules');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('rules:write');
  const cam = useCamera(id);
  const siteId = cam.data?.site_id ?? '';
  const defs = useRuleDefinitions();
  const configs = useRuleConfigs({ site_id: siteId });
  const zones = useZones({ camera_id: id });
  const placement = usePlacement(siteId, !!siteId);
  const quality = useQuality(siteId || undefined, !!siteId);
  useCrumb(cam.data?.name ? t('cameraCrumb') : null);
  const zoneKinds = new Set((zones.data ?? []).map((z) => z.kind));
  const ql = quality.data?.cameras.find((c) => c.camera_id === id);
  const add = useMutation({
    mutationFn: (d: RuleDefinition) => post('/rule-configs', { body: { rule_id: d.id ?? '', site_id: siteId, camera_id: id, enabled: true, shadow: true, thresholds: bodyObject(defaultParams(d)) } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['rule-configs'] }); toast.success(t('setUpDone')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const toggle = useMutation({
    mutationFn: ({ c, enabled }: { c: RuleConfig; enabled: boolean }) => patch('/rule-configs/{id}', { params: { id: c.id! }, headers: ifMatch(c.version), body: { enabled } }),
    onSuccess: (_r, v) => toast.success(v.enabled ? t('turnedOn') : t('turnedOff')),
    onError: (e) => toast.error(isConflict(e) ? tr('conflict') : errMsg(e)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['rule-configs'] }),
  });
  if (cam.isPending) return <PageSkeleton />;
  if (cam.error) return <ErrorState error={cam.error} onRetry={() => void cam.refetch()} />;
  const kind = cam.data.kind ?? 'general';
  const suits = (d: RuleDefinition) => !d.required_camera_kinds?.length || d.required_camera_kinds.includes(kind) || kind === 'general';
  const list = (defs.data ?? []).filter((d) => !d.internal && suits(d));
  return (
    <>
      <BackLink href={`/cameras/${id}`} label={cam.data.name ?? ''} />
      <PageHeader title={t('cameraTitle', { name: cam.data.name ?? '' })} description={t('cameraSubtitle')} actions={<LinkButton href={`/cameras/${id}/zones`} variant="secondary">{t('editZones')}</LinkButton>} />
      <AccessBanner reason={access.reason} />
      {ql && ql.status === 'poor' ? <div role="alert" className="mb-4 flex items-center gap-2 rounded-lg border border-warning/30 bg-warning-bg px-4 py-2.5 text-[13px] text-warning" data-testid="quality-gate"><CircleAlert className="size-4" aria-hidden />{t('qualityGate', { score: Math.round(ql.score ?? 0) })}</div> : null}
      {defs.isPending || configs.isPending ? <SkeletonRows rows={5} /> : defs.error ? <ErrorState error={defs.error} onRetry={() => void defs.refetch()} /> : !list.length ? <EmptyState icon={<ShieldCheck />} title={t('noneSuit')} description={t('noneSuitHint')} /> : (
        <ul className="grid gap-2 md:grid-cols-2" data-testid="camera-rules">
          {list.map((d) => {
            const c = (configs.data ?? []).find((x) => x.rule_id === d.id && x.camera_id === id) ?? (configs.data ?? []).find((x) => x.rule_id === d.id && !x.camera_id);
            const missing = (d.required_zone_kinds ?? []).filter((k) => !zoneKinds.has(k));
            const score = placement.data?.find((p) => p.camera_id === id && p.pack === d.pack);
            const name = localized(d.name, locale) || (d.id ?? '');
            return (
              <li key={d.id} className="grid gap-2 rounded-xl border border-border bg-surface p-3">
                <div className="flex items-start justify-between gap-2">
                  <span className="grid min-w-0"><span className="text-[13px] font-medium">{name}</span><span className="text-[11px] text-faint">{tr.has(`packs.${d.pack}`) ? tr(`packs.${d.pack}`) : d.pack}{c && !c.camera_id ? ` · ${t('siteWide')}` : ''}</span></span>
                  {c ? <Switch checked={!!c.enabled} disabled={!access.allowed} onCheckedChange={(v) => toggle.mutate({ c, enabled: v })} aria-label={tr('enableRule', { name })} /> : access.allowed ? <Button size="xs" variant="secondary" disabled={missing.length > 0} loading={add.isPending && add.variables?.id === d.id} onClick={() => add.mutate(d)}>{tr('setUp')}</Button> : null}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {c ? <StatusBadge status={ruleStatus(c) === 'on' ? 'ok' : ruleStatus(c) === 'shadow' ? 'info' : 'paused'} label={t(`status.${ruleStatus(c)}`)} size="sm" /> : null}
                  <SeverityBadge severity={c?.severity ?? d.default_severity} />
                  {score ? <StatusBadge status={score.result === 'pass' ? 'ok' : score.result === 'warn' ? 'warning' : 'failed'} label={t('placement', { result: t(`placementResult.${score.result}`) })} size="sm" /> : null}
                </div>
                {missing.length ? <p className="text-xs text-warning">{t('needsZones', { kinds: missing.join(', ') })} <Link className="underline" href={`/cameras/${id}/zones`}>{t('editZones')}</Link></p> : null}
                {c ? <div className="flex gap-2"><LinkButton href={`/rules/${c.id}`} size="xs" variant="ghost">{t('thresholds')}</LinkButton><LinkButton href={`/rules/${c.id}/test?camera=${id}`} size="xs" variant="ghost"><FlaskConical aria-hidden />{t('test')}</LinkButton></div> : null}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// /rules/[id] — threshold editor
// ---------------------------------------------------------------------------------------------------
const TABS = ['thresholds', 'delivery', 'history'] as const;

export function RuleThresholds({ id }: { id: string }) {
  const locale = useLocale();
  const q = useRuleConfig(id);
  const def = useRuleDefinition(q.data?.rule_id ?? '');
  useCrumb(def.data ? localized(def.data.name, locale) : null);
  if (q.isPending || (q.data && def.isPending)) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (def.error || !def.data) return <ErrorState error={def.error ?? new Error('rule')} onRetry={() => void def.refetch()} />;
  return <ThresholdEditor key={q.data.version ?? 0} config={q.data} def={def.data} reload={() => void q.refetch()} />;
}

function ThresholdEditor({ config, def, reload }: { config: RuleConfig; def: RuleDefinition; reload: () => void }) {
  const t = useTranslations('rulePacks');
  const tr = useTranslations('rules');
  const tv = useTranslations('validation');
  const ts = useTranslations('severity');
  const tc = useTranslations('cfgCommon');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('rules:write');
  const [tab, setTab] = useUrlTab(TABS, 'thresholds');
  const [conflict, setConflict] = useState(false);
  const schedules = useSchedules(config.site_id ?? undefined);
  const chains = useEscalationPolicies();
  const zones = useZones({ site_id: config.site_id ?? '', ...(config.camera_id ? { camera_id: config.camera_id } : {}) }, !!config.site_id);
  const params = ruleParams(def);
  const vp = asRecord(config.verification_policy);
  const schema = z.object({
    params: buildParamsSchema(def),
    severity: z.enum(SEVERITIES),
    cooldown_s: z.coerce.number().int('integer').min(0, 'min').max(86_400, 'max'),
    verification: z.enum(['none', 'classifier', 'vlm']),
    min_score: z.coerce.number().min(0, 'min').max(1, 'max'),
    schedule_id: z.string(),
    escalation_policy_id: z.string(),
    shadow: z.boolean(),
    zone_ids: z.array(z.string()),
  }).superRefine((v, ctx) => {
    if (requiresVerification(def) && v.verification === 'none' && (v.severity === 'high' || v.severity === 'critical')) ctx.addIssue({ code: 'custom', path: ['verification'], message: 'verificationRequired' });
  });
  type F = z.infer<typeof schema>;
  const defaults: F = {
    params: { ...defaultParams(def), ...(asRecord(config.thresholds) as Thresholds) } as F['params'],
    severity: (SEVERITIES as readonly string[]).includes(config.severity ?? '') ? (config.severity as F['severity']) : ((def.default_severity as F['severity']) ?? 'medium'),
    cooldown_s: config.cooldown_s ?? def.default_cooldown_s ?? 600,
    verification: vp.mode === 'classifier' || vp.mode === 'vlm' || vp.mode === 'none' ? vp.mode : requiresVerification(def) ? 'vlm' : 'none',
    min_score: typeof vp.min_score === 'number' ? vp.min_score : 0.6,
    schedule_id: config.schedule_id ?? '',
    escalation_policy_id: config.escalation_policy_id ?? '',
    shadow: !!config.shadow,
    zone_ids: config.zone_ids ?? [],
  };
  const form = useForm<F>({ resolver: zodResolver(schema) as never, defaultValues: defaults });
  const verification = useWatch({ control: form.control, name: 'verification' });
  const e = form.formState.errors;
  const save = useMutation({
    mutationFn: (v: F) => patch('/rule-configs/{id}', {
      params: { id: config.id! },
      headers: ifMatch(config.version),
      body: {
        thresholds: bodyObject({ ...asRecord(def.default_thresholds), ...asRecord(config.thresholds), ...v.params }),
        severity: v.severity,
        cooldown_s: v.cooldown_s,
        verification_policy: v.verification === 'none' ? { mode: 'none' } : { mode: v.verification, min_score: v.min_score, frames: 6 },
        schedule_id: v.schedule_id || null,
        escalation_policy_id: v.escalation_policy_id || null,
        shadow: v.shadow,
        zone_ids: v.zone_ids,
      },
    }),
    onSuccess: () => {
      toast.success(tr('saved'));
      void qc.invalidateQueries({ queryKey: ['rule-configs'] });
    },
    onError: (err) => (isConflict(err) ? setConflict(true) : toast.error(errMsg(err))),
  });
  const pErr = (k: string) => {
    const m = (e.params as Record<string, { message?: string }> | undefined)?.[k]?.message;
    return m ? (tv.has(m) ? tv(m) : m) : undefined;
  };
  const dis = !access.allowed;
  const name = localized(def.name, locale) || (def.id ?? '');
  const dirty = form.formState.isDirty;
  return (
    <>
      <BackLink href="/rules" label={tr('title')} />
      <PageHeader
        title={name}
        description={localized((def as { description?: unknown }).description, locale) || undefined}
        meta={<div className="flex flex-wrap gap-1.5"><StatusBadge status={ruleStatus(config) === 'on' ? 'ok' : ruleStatus(config) === 'shadow' ? 'info' : 'paused'} label={t(`status.${ruleStatus(config)}`)} size="sm" /><Badge tone="outline" size="sm">v{config.version ?? 1}</Badge><Badge tone="outline" size="sm">{def.id}</Badge></div>}
        actions={<LinkButton href={`/rules/${config.id}/test`} variant="secondary" data-testid="open-test"><FlaskConical aria-hidden />{t('testOnClip')}</LinkButton>}
      />
      <AccessBanner reason={access.reason} />
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); reload(); }} /> : null}
      <form noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))}>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mb-4">
            <TabsTrigger value="thresholds">{t('tabs.thresholds')}</TabsTrigger>
            <TabsTrigger value="delivery">{t('tabs.delivery')}</TabsTrigger>
            <TabsTrigger value="history">{t('tabs.history')}</TabsTrigger>
          </TabsList>
          <TabsContent value="thresholds" className="grid gap-4 xl:grid-cols-3">
            <Section className="xl:col-span-2" title={tr('thresholds')} description={t('thresholdsHint')}>
              {!params.length ? <p className="text-xs text-muted-foreground">{t('noThresholds')}</p> : (
                <div className="grid gap-5" data-testid="threshold-fields">
                  {params.map(([key, p]) => {
                    const label = `${localized(p.title, locale)}${p.unit ? ` (${tr(`units.${p.unit}`)})` : ''}`;
                    if (p.type === 'boolean') return <Controller key={key} control={form.control} name={`params.${key}` as never} render={({ field }) => <label className="flex items-center justify-between gap-3 text-[13px]"><span className="font-medium">{label}</span><Switch checked={Boolean(field.value)} disabled={dis} onCheckedChange={field.onChange} aria-label={label} /></label>} />;
                    if (p.enum) return <Controller key={key} control={form.control} name={`params.${key}` as never} render={({ field }) => <Field label={label} error={pErr(key)}>{(fp) => <Select id={fp.id} value={String(field.value ?? '')} disabled={dis} onValueChange={field.onChange} options={p.enum!.map((v) => ({ value: v, label: tr.has(`enumValues.${v}`) ? tr(`enumValues.${v}`) : v }))} className="w-full" />}</Field>} />;
                    if (p.type === 'string') return <Field key={key} label={label} error={pErr(key)}>{(fp) => <Input {...fp} disabled={dis} {...form.register(`params.${key}` as never)} />}</Field>;
                    const hasRange = p.minimum !== undefined && p.maximum !== undefined;
                    return (
                      <Controller key={key} control={form.control} name={`params.${key}` as never} render={({ field }) => (
                        <Field label={label} error={pErr(key)} hint={hasRange ? `${tr('range', { min: p.minimum!, max: p.maximum! })} · ${t('default', { v: String(p.default) })}` : t('default', { v: String(p.default) })}>
                          {(fp) => (
                            <div className="grid grid-cols-[1fr_6rem] items-center gap-3">
                              {hasRange ? <Slider min={p.minimum} max={p.maximum} step={p.type === 'integer' ? 1 : (p.maximum! - p.minimum!) / 100} value={[Number(field.value) || 0]} disabled={dis} onValueChange={(v) => field.onChange(v[0])} thumbLabel={label} /> : <span />}
                              <Input {...fp} type="number" inputMode="decimal" step={p.type === 'integer' ? 1 : 'any'} min={p.minimum} max={p.maximum} disabled={dis} value={String(field.value ?? '')} onChange={(ev) => field.onChange(ev.target.value)} data-testid={`threshold-${key}`} />
                            </div>
                          )}
                        </Field>
                      )} />
                    );
                  })}
                </div>
              )}
              <div className="mt-4 flex justify-end">
                <Button type="button" variant="ghost" size="sm" disabled={dis} onClick={() => form.setValue('params', defaultParams(def) as F['params'], { shouldDirty: true })}>{t('resetDefaults')}</Button>
              </div>
            </Section>
            <div className="grid content-start gap-4">
              <Section title={t('behaviour')}>
                <div className="grid gap-4">
                  <Controller control={form.control} name="shadow" render={({ field }) => <label className="flex items-start justify-between gap-3 text-[13px]"><span className="grid"><span className="font-medium">{t('shadow')}</span><span className="text-xs text-muted-foreground">{t('shadowHint')}</span></span><Switch checked={field.value} disabled={dis} onCheckedChange={field.onChange} aria-label={t('shadow')} data-testid="shadow-toggle" /></label>} />
                  <Controller control={form.control} name="severity" render={({ field }) => <Field label={tr('severity')}>{(fp) => <Select id={fp.id} value={field.value} disabled={dis} onValueChange={field.onChange} options={SEVERITIES.map((s) => ({ value: s, label: ts(s) }))} className="w-full" />}</Field>} />
                  <Controller control={form.control} name="verification" render={({ field }) => <Field label={tr('verification')} hint={tr('verificationHint')} error={e.verification?.message ? tv(e.verification.message) : undefined}>{(fp) => <Select id={fp.id} value={field.value} disabled={dis} onValueChange={field.onChange} options={(['none', 'classifier', 'vlm'] as const).map((m) => ({ value: m, label: tr(`verificationModes.${m}`) }))} className="w-full" />}</Field>} />
                  {verification !== 'none' ? <Field label={t('minScore')} error={e.min_score?.message ? tv(e.min_score.message) : undefined}>{(fp) => <Input {...fp} type="number" step={0.05} min={0} max={1} disabled={dis} {...form.register('min_score')} />}</Field> : null}
                  <Field label={tr('cooldown')} hint={tr('cooldownHint')} error={e.cooldown_s?.message ? tv(e.cooldown_s.message) : undefined}>{(fp) => <Input {...fp} type="number" min={0} max={86400} disabled={dis} {...form.register('cooldown_s')} />}</Field>
                </div>
              </Section>
            </div>
          </TabsContent>
          <TabsContent value="delivery" className="grid gap-4 xl:grid-cols-2">
            <Section title={t('whenWho')}>
              <div className="grid gap-4">
                <Controller control={form.control} name="schedule_id" render={({ field }) => <Field label={tr('schedule')} hint={tr('scheduleHint')}>{(fp) => <Select id={fp.id} value={field.value || 'always'} disabled={dis} onValueChange={(v) => field.onChange(v === 'always' ? '' : v)} options={[{ value: 'always', label: tr('scheduleModes.always') }, ...(schedules.data ?? []).map((s) => ({ value: s.id!, label: s.name ?? '' }))]} className="w-full" />}</Field>} />
                <Controller control={form.control} name="escalation_policy_id" render={({ field }) => <Field label={t('chain')} hint={t('chainHint')}>{(fp) => <Select id={fp.id} value={field.value || 'default'} disabled={dis} onValueChange={(v) => field.onChange(v === 'default' ? '' : v)} options={[{ value: 'default', label: t('chainDefault') }, ...(chains.data ?? []).map((c) => ({ value: c.id!, label: c.name ?? '' }))]} className="w-full" />}</Field>} />
                <div className="flex gap-2 text-xs"><Link className="underline" href="/schedules">{t('manageSchedules')}</Link><Link className="underline" href="/escalation-chains">{t('manageChains')}</Link></div>
              </div>
            </Section>
            <Section title={t('zones')} description={t('zonesHint', { kinds: (def.required_zone_kinds ?? []).join(', ') || '—' })}>
              {zones.isPending ? <SkeletonRows rows={2} /> : !zones.data?.length ? <p className="text-xs text-muted-foreground">{t('noZones')}</p> : (
                <Controller control={form.control} name="zone_ids" render={({ field }) => (
                  <fieldset className="grid gap-1.5 sm:grid-cols-2">
                    <legend className="sr-only">{t('zones')}</legend>
                    {zones.data!.map((z) => (
                      <label key={z.id} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-2 text-[13px]">
                        <Checkbox checked={field.value.includes(z.id!)} disabled={dis} onCheckedChange={(v) => field.onChange(v ? [...field.value, z.id!] : field.value.filter((x) => x !== z.id))} aria-label={z.name ?? ''} />
                        <span className="truncate">{z.name}</span><span className="ms-auto text-[11px] text-faint">{z.kind}</span>
                      </label>
                    ))}
                  </fieldset>
                )} />
              )}
            </Section>
          </TabsContent>
          <TabsContent value="history">
            <VersionHistory entityType="rule_configs" entityId={config.id ?? undefined} canRollback={access.allowed} invalidate={[['rule-configs']]} onRestored={() => reload()} rowTestId="rule-version" />
          </TabsContent>
        </Tabs>
        {tab !== 'history' ? (
          <div className="sticky bottom-0 z-10 mt-4 flex justify-end gap-2 border-t border-border bg-background/95 py-3 backdrop-blur">
            <Button type="button" variant="ghost" disabled={!dirty} onClick={() => form.reset(defaults)}>{tc('discard')}</Button>
            <Button type="submit" loading={save.isPending} disabled={dis || !dirty} data-testid="rule-save">{tc('saveChanges')}</Button>
          </div>
        ) : null}
      </form>
    </>
  );
}


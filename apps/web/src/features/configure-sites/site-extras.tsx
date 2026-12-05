'use client';
/**
 * Per-site configuration sub-pages: evidence escrow (BL-01), opening/closing checklists + shutter (BL-07),
 * guard patrol (BL-22), bandwidth & budget mode (BL-21), camera placement scores (BL-36) and the floor
 * plan / camera map. Each is a draft-and-save form: SaveBar, If-Match where the resource carries a
 * version, 412 → ConflictNotice, 501 → "not switched on" notice, read-only for view-as / no permission.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, Camera, ClipboardCheck, Footprints, Gauge, LayoutDashboard, Map as MapIcon, Plus, RotateCw, ShieldCheck, Trash2, Vault } from 'lucide-react';
import { patch, put } from '@/lib/api/client';
import { asNumber, asRecord, bodyObject } from '@/lib/api/json';
import { cn, formatPaise } from '@/lib/utils';
import { useCrumb } from '@/components/shell/shell-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { AreaTrendChart, DonutChart } from '@/components/ds/charts';
import { Checkbox, Slider, Switch } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useBandwidth, useCameraList, useChecklists, useEscrow, useEscrowConfig, usePatrol, usePlacement, useSite, useZones } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, formatBytes, ifMatch, isConflict, isNotImplemented, KeyValues, PageSkeleton, SaveBar, Section, StatusBadge, useWriteAccess } from '@/features/configure-shared/ui';

type Site = NonNullable<ReturnType<typeof useSite>['data']>;

/** Shared frame: site load, breadcrumb, back link, header, access banner. */
function SitePage({ id, titleKey, descKey, icon, actions, children }: { id: string; titleKey: string; descKey: string; icon?: ReactNode; actions?: ReactNode; children: (site: Site) => ReactNode }) {
  const t = useTranslations('siteExtras');
  const site = useSite(id);
  useCrumb(site.data?.name ? t(`${titleKey}.crumb`) : null);
  if (site.isPending) return <PageSkeleton />;
  if (site.error) return <ErrorState error={site.error} onRetry={() => void site.refetch()} />;
  return (
    <>
      <BackLink href={`/sites/${id}`} label={site.data.name ?? ''} />
      <PageHeader title={<span className="inline-flex items-center gap-2">{icon ? <span className="text-primary [&_svg]:size-5" aria-hidden>{icon}</span> : null}{t(`${titleKey}.title`)}</span>} description={t(descKey)} actions={actions} />
      {children(site.data)}
    </>
  );
}

function NotOn() {
  const tc = useTranslations('cfgCommon');
  return <div role="status" className="mb-4 rounded-lg border border-border bg-surface-2 px-4 py-2.5 text-[13px] text-muted-foreground" data-testid="not-implemented">{tc('notImplemented')}</div>;
}

/** Local draft of a server object; resets whenever the server copy changes. */
function useDraft<T>(server: T | undefined) {
  const [draft, setDraft] = useState<T | undefined>(server);
  const key = JSON.stringify(server ?? null);
  // eslint-disable-next-line react-hooks/set-state-in-effect, react-hooks/exhaustive-deps -- reset the local draft whenever the server copy changes
  useEffect(() => setDraft(server), [key]);
  const dirty = draft !== undefined && JSON.stringify(draft) !== key;
  return { draft, setDraft, dirty, reset: () => setDraft(server) };
}

function useSaveHandlers(onConflict: () => void) {
  const errMsg = useErrorMessage();
  const tc = useTranslations('cfgCommon');
  return (e: unknown) => {
    if (isConflict(e)) return onConflict();
    if (isNotImplemented(e)) return toast.error(tc('notImplemented'));
    toast.error(errMsg(e));
  };
}

function ToggleRow({ label, hint, checked, onChange, disabled, testId }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; testId?: string }) {
  return (
    <label className="flex items-start justify-between gap-3 text-[13px]">
      <span className="grid"><span className="font-medium">{label}</span>{hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}</span>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={label} data-testid={testId} />
    </label>
  );
}

function CameraPicker({ siteId, value, onChange, disabled, label }: { siteId: string; value: string[]; onChange: (v: string[]) => void; disabled?: boolean; label: string }) {
  const cams = useCameraList(siteId);
  if (cams.isPending) return <SkeletonRows rows={2} />;
  if (!cams.data?.length) return <p className="text-xs text-muted-foreground">—</p>;
  return (
    <fieldset className="grid gap-1.5 sm:grid-cols-2">
      <legend className="sr-only">{label}</legend>
      {cams.data.map((c) => (
        <label key={c.id} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-2 text-[13px]">
          <Checkbox checked={value.includes(c.id!)} disabled={disabled} onCheckedChange={(v) => onChange(v ? [...value, c.id!] : value.filter((x) => x !== c.id))} aria-label={c.name ?? ''} />
          <span className="truncate">{c.name}</span>
        </label>
      ))}
    </fieldset>
  );
}

// ---------------------------------------------------------------------------------------------------
// Escrow (BL-01)
// ---------------------------------------------------------------------------------------------------
export function SiteEscrow({ id }: { id: string }) {
  const t = useTranslations('siteExtras');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const access = useWriteAccess('sites:write');
  const q = useEscrowConfig(id);
  const status = useEscrow(id);
  const cams = useCameraList(id);
  const [conflict, setConflict] = useState(false);
  const { draft, setDraft, dirty, reset } = useDraft(q.data);
  const onErr = useSaveHandlers(() => setConflict(true));
  const save = useMutation({
    mutationFn: () => put('/sites/{id}/escrow-config', { params: { id }, headers: ifMatch(q.data?.updated_at ?? null), body: { enabled: draft!.enabled, buffer_hours: draft!.buffer_hours, keyframe_interval_s: draft!.keyframe_interval_s, camera_ids: draft!.camera_ids } }),
    onSuccess: (r) => { qc.setQueryData(['sites', id, 'escrow-config'], r); void qc.invalidateQueries({ queryKey: ['escrow'] }); toast.success(t('escrow.saved')); },
    onError: onErr,
  });
  const st = status.data?.[0];
  const dis = !access.allowed || !!q.error;
  // Client-side estimate scales the server's estimate by cameras and buffer so the owner sees the effect before saving.
  const est = useMemo(() => {
    if (!q.data || !draft) return null;
    const baseCams = Math.max(1, q.data.camera_ids.length);
    const f = (draft.camera_ids.length / baseCams) * (q.data.keyframe_interval_s / Math.max(5, draft.keyframe_interval_s));
    return draft.enabled ? { bytes: q.data.estimated_month_bytes * f, paise: Math.round(q.data.estimated_month_cost_paise * f) } : { bytes: 0, paise: 0 };
  }, [q.data, draft]);
  return (
    <SitePage id={id} titleKey="escrow" descKey="escrow.desc" icon={<Vault />}>
      {(site) => (
        <>
          {q.error && isNotImplemented(q.error) ? <NotOn /> : null}
          {q.error && !isNotImplemented(q.error) ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          <AccessBanner reason={access.reason} />
          {conflict ? <ConflictNotice onReload={() => { setConflict(false); void q.refetch(); }} /> : null}
          {q.isPending ? <PageSkeleton cards={2} /> : draft ? (
            <div className="grid gap-4 xl:grid-cols-3">
              <div className="grid content-start gap-4 xl:col-span-2">
                <Section title={t('escrow.settings')}>
                  <div className="grid gap-4">
                    {draft.enabled ? (
                      <ConfirmDialog
                        trigger={<span className="contents"><ToggleRow label={t('escrow.enabled')} hint={t('escrow.enabledHint')} checked={draft.enabled} onChange={() => undefined} disabled={dis} testId="escrow-enabled" /></span>}
                        title={t('escrow.offTitle')}
                        description={t('escrow.offDesc')}
                        confirmLabel={t('escrow.turnOff')}
                        confirmText={site.code ?? 'OFF'}
                        onConfirm={() => setDraft({ ...draft, enabled: false })}
                      />
                    ) : (
                      <ToggleRow label={t('escrow.enabled')} hint={t('escrow.enabledHint')} checked={false} onChange={(v) => setDraft({ ...draft, enabled: v })} disabled={dis} testId="escrow-enabled" />
                    )}
                    <div className={cn('grid gap-4 sm:grid-cols-2', !draft.enabled && 'opacity-60')}>
                      <div className="grid gap-2">
                        <span className="text-[13px] font-medium">{t('escrow.buffer', { h: draft.buffer_hours })}</span>
                        <Slider min={1} max={168} step={1} value={[draft.buffer_hours]} onValueChange={(v) => setDraft({ ...draft, buffer_hours: v[0] ?? 24 })} disabled={dis || !draft.enabled} thumbLabel={t('escrow.bufferLabel')} />
                        <span className="text-xs text-muted-foreground">{t('escrow.bufferHint')}</span>
                      </div>
                      <Field label={t('escrow.keyframe')} hint={t('escrow.keyframeHint')}>{(p) => <Input {...p} type="number" min={5} max={60} value={draft.keyframe_interval_s} disabled={dis || !draft.enabled} onChange={(e) => setDraft({ ...draft, keyframe_interval_s: Math.min(60, Math.max(5, Number(e.target.value) || 5)) })} />}</Field>
                    </div>
                  </div>
                </Section>
                <Section title={t('escrow.cameras', { n: draft.camera_ids.length, total: cams.data?.length ?? 0 })} description={t('escrow.camerasHint')} icon={<Camera />}>
                  <CameraPicker siteId={id} value={draft.camera_ids} onChange={(v) => setDraft({ ...draft, camera_ids: v })} disabled={dis || !draft.enabled} label={t('escrow.camerasLabel')} />
                </Section>
              </div>
              <div className="grid content-start gap-4">
                <Section title={t('escrow.status')} icon={<ShieldCheck />}>
                  {status.isPending ? <SkeletonRows rows={3} /> : st ? (
                    <KeyValues items={[
                      { label: tc('status'), value: <StatusBadge status={st.status} label={t(`escrow.st.${st.status}`)} size="sm" /> },
                      { label: t('escrow.lastKeyframe'), value: <Time value={st.last_keyframe_at ?? null} mode="relative" /> },
                      { label: t('escrow.objects'), value: st.objects_24h.toLocaleString('en-IN') },
                      { label: t('escrow.month'), value: `${formatBytes(st.bytes_month)} · ${formatPaise(st.cost_month_paise)}` },
                    ]} />
                  ) : <p className="text-xs text-muted-foreground">{tc('notAvailable')}</p>}
                </Section>
                <Section title={t('escrow.estimate')}>
                  {est ? (
                    <div className="grid gap-1" data-testid="escrow-estimate">
                      <span className="text-2xl font-semibold tabular">{formatPaise(est.paise)}</span>
                      <span className="text-xs text-muted-foreground">{t('escrow.estimateHint', { size: formatBytes(est.bytes) })}</span>
                    </div>
                  ) : null}
                </Section>
              </div>
            </div>
          ) : null}
          <SaveBar dirty={dirty} saving={save.isPending} disabled={dis || (draft?.enabled === true && draft.camera_ids.length === 0)} onSave={() => save.mutate()} onReset={reset} />
        </>
      )}
    </SitePage>
  );
}

// ---------------------------------------------------------------------------------------------------
// Checklists & shutter (BL-07)
// ---------------------------------------------------------------------------------------------------
export function SiteChecklists({ id }: { id: string }) {
  const t = useTranslations('siteExtras');
  const locale = useLocale();
  const qc = useQueryClient();
  const access = useWriteAccess('sites:write');
  const q = useChecklists(id);
  const cams = useCameraList(id);
  const [conflict, setConflict] = useState(false);
  const { draft, setDraft, dirty, reset } = useDraft(q.data);
  const onErr = useSaveHandlers(() => setConflict(true));
  const dis = !access.allowed || !!q.error;
  const invalid = draft?.closing_items.some((i) => !i.label.en.trim()) ?? false;
  const save = useMutation({
    mutationFn: () => put('/sites/{id}/checklists', { params: { id }, headers: ifMatch(q.data?.updated_at ?? null), body: {
      auto_arm: draft!.auto_arm, ...(draft!.auto_arm_after_hours != null ? { auto_arm_after_hours: draft!.auto_arm_after_hours } : {}), opening_report: draft!.opening_report,
      shutter_camera_ids: draft!.shutter_camera_ids, shutter_open_grace_min: draft!.shutter_open_grace_min,
      closing_items: draft!.closing_items.map((i) => ({ key: i.key, enabled: i.enabled, label: { en: i.label.en.trim(), ...(i.label.ta ? { ta: i.label.ta.trim() } : {}) }, ...(i.camera_id ? { camera_id: i.camera_id } : {}) })),
    } }),
    onSuccess: (r) => { qc.setQueryData(['sites', id, 'checklists'], r); toast.success(t('checklists.saved')); },
    onError: onErr,
  });
  const setItem = (i: number, p: Partial<NonNullable<typeof draft>['closing_items'][number]>) => setDraft({ ...draft!, closing_items: draft!.closing_items.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const move = (i: number, d: -1 | 1) => {
    const a = [...draft!.closing_items];
    const [x] = a.splice(i, 1);
    a.splice(i + d, 0, x!);
    setDraft({ ...draft!, closing_items: a });
  };
  return (
    <SitePage id={id} titleKey="checklists" descKey="checklists.desc" icon={<ClipboardCheck />}>
      {() => (
        <>
          {q.error && isNotImplemented(q.error) ? <NotOn /> : null}
          {q.error && !isNotImplemented(q.error) ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          <AccessBanner reason={access.reason} />
          {conflict ? <ConflictNotice onReload={() => { setConflict(false); void q.refetch(); }} /> : null}
          {q.isPending ? <PageSkeleton cards={2} /> : draft ? (
            <div className="grid gap-4 xl:grid-cols-2">
              <Section title={t('checklists.shutter')} description={t('checklists.shutterHint')}>
                <div className="grid gap-4">
                  <CameraPicker siteId={id} value={draft.shutter_camera_ids} onChange={(v) => setDraft({ ...draft, shutter_camera_ids: v })} disabled={dis} label={t('checklists.shutterCams')} />
                  <Field label={t('checklists.grace')} hint={t('checklists.graceHint')}>{(p) => <Input {...p} type="number" min={0} max={240} value={draft.shutter_open_grace_min} disabled={dis} onChange={(e) => setDraft({ ...draft, shutter_open_grace_min: Math.min(240, Math.max(0, Number(e.target.value) || 0)) })} className="max-w-32" />}</Field>
                </div>
              </Section>
              <Section title={t('checklists.arming')}>
                <div className="grid gap-4">
                  <ToggleRow label={t('checklists.autoArm')} hint={t('checklists.autoArmHint')} checked={draft.auto_arm} disabled={dis} onChange={(v) => setDraft({ ...draft, auto_arm: v })} />
                  {draft.auto_arm ? <Field label={t('checklists.autoArmAfter')}>{(p) => <Input {...p} type="number" min={0} max={24} step={0.5} value={draft.auto_arm_after_hours ?? 0.5} disabled={dis} onChange={(e) => setDraft({ ...draft, auto_arm_after_hours: Math.min(24, Math.max(0, Number(e.target.value) || 0)) })} className="max-w-32" />}</Field> : null}
                  <ToggleRow label={t('checklists.openingReport')} hint={t('checklists.openingReportHint')} checked={draft.opening_report} disabled={dis} onChange={(v) => setDraft({ ...draft, opening_report: v })} />
                </div>
              </Section>
              <Section className="xl:col-span-2" title={t('checklists.closing', { n: draft.closing_items.length })} description={t('checklists.closingHint')} actions={!dis ? <Button size="sm" variant="secondary" onClick={() => setDraft({ ...draft, closing_items: [...draft.closing_items, { key: `item_${Date.now().toString(36)}`, enabled: true, label: { en: '', ta: '' }, camera_id: null }] })} data-testid="checklist-add"><Plus aria-hidden />{t('checklists.addItem')}</Button> : undefined}>
                {!draft.closing_items.length ? <EmptyState compact icon={<ClipboardCheck />} title={t('checklists.noItems')} description={t('checklists.noItemsHint')} /> : (
                  <ol className="grid gap-2" data-testid="checklist-items">
                    {draft.closing_items.map((it, i) => (
                      <li key={it.key} className="grid gap-2 rounded-lg border border-border p-3 md:grid-cols-[auto_1fr_1fr_12rem_auto] md:items-center">
                        <Switch checked={it.enabled} disabled={dis} onCheckedChange={(v) => setItem(i, { enabled: v })} aria-label={t('checklists.itemEnabled', { n: i + 1 })} />
                        <Field label={t('checklists.labelEn')} error={!it.label.en.trim() ? t('checklists.required') : undefined}>{(p) => <Input {...p} value={it.label.en} maxLength={120} disabled={dis} onChange={(e) => setItem(i, { label: { ...it.label, en: e.target.value } })} />}</Field>
                        <Field label={t('checklists.labelTa')}>{(p) => <Input {...p} lang="ta" value={it.label.ta ?? ''} maxLength={120} disabled={dis} onChange={(e) => setItem(i, { label: { ...it.label, ta: e.target.value } })} />}</Field>
                        <Field label={t('checklists.verifyCam')}>{(p) => <Select id={p.id} value={it.camera_id ?? 'none'} disabled={dis} onValueChange={(v) => setItem(i, { camera_id: v === 'none' ? null : v })} options={[{ value: 'none', label: t('checklists.manual') }, ...(cams.data ?? []).map((c) => ({ value: c.id!, label: c.name ?? '' }))]} className="w-full" />}</Field>
                        <div className="flex gap-1">
                          <IconButton label={t('checklists.up', { n: i + 1 })} size="sm" variant="ghost" disabled={dis || i === 0} onClick={() => move(i, -1)}><ArrowUp /></IconButton>
                          <IconButton label={t('checklists.down', { n: i + 1 })} size="sm" variant="ghost" disabled={dis || i === draft.closing_items.length - 1} onClick={() => move(i, 1)}><ArrowDown /></IconButton>
                          <IconButton label={t('checklists.remove', { name: (locale === 'ta' && it.label.ta) || it.label.en || String(i + 1) })} size="sm" variant="ghost" disabled={dis} onClick={() => setDraft({ ...draft, closing_items: draft.closing_items.filter((_, j) => j !== i) })}><Trash2 /></IconButton>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </Section>
            </div>
          ) : null}
          <SaveBar dirty={dirty} saving={save.isPending} disabled={dis || invalid} onSave={() => save.mutate()} onReset={reset} />
        </>
      )}
    </SitePage>
  );
}

// ---------------------------------------------------------------------------------------------------
// Patrol (BL-22)
// ---------------------------------------------------------------------------------------------------
export function SitePatrol({ id }: { id: string }) {
  const t = useTranslations('siteExtras');
  const qc = useQueryClient();
  const access = useWriteAccess('sites:write');
  const q = usePatrol(id);
  const zones = useZones({ site_id: id });
  const [conflict, setConflict] = useState(false);
  const { draft, setDraft, dirty, reset } = useDraft(q.data);
  const onErr = useSaveHandlers(() => setConflict(true));
  const dis = !access.allowed || !!q.error;
  const zoneOpts = (zones.data ?? []).map((z) => ({ value: z.id!, label: z.name ?? '' }));
  const dupes = draft ? draft.checkpoints.filter((c, i) => draft.checkpoints.findIndex((x) => x.zone_id === c.zone_id) !== i).length : 0;
  const invalid = !!draft && (draft.enabled && draft.checkpoints.length === 0 || draft.checkpoints.some((c) => !c.name.trim() || !c.zone_id) || dupes > 0);
  const save = useMutation({
    mutationFn: () => put('/sites/{id}/patrol-config', { params: { id }, headers: ifMatch(q.data?.updated_at ?? null), body: { enabled: draft!.enabled, checkpoints: draft!.checkpoints.map((c) => ({ name: c.name.trim(), zone_id: c.zone_id })), ...(draft!.guard_zone_id ? { guard_zone_id: draft!.guard_zone_id } : {}), post_empty_min: draft!.post_empty_min, round_interval_min: draft!.round_interval_min, sleeping_min: draft!.sleeping_min } }),
    onSuccess: (r) => { qc.setQueryData(['sites', id, 'patrol-config'], r); toast.success(t('patrol.saved')); },
    onError: onErr,
  });
  const num = (k: 'post_empty_min' | 'round_interval_min' | 'sleeping_min', min: number, max: number, label: string, hint: string) => (
    <Field label={label} hint={hint}>{(p) => <Input {...p} type="number" min={min} max={max} value={draft![k]} disabled={dis || !draft!.enabled} onChange={(e) => setDraft({ ...draft!, [k]: Math.min(max, Math.max(min, Number(e.target.value) || min)) })} />}</Field>
  );
  return (
    <SitePage id={id} titleKey="patrol" descKey="patrol.desc" icon={<Footprints />}>
      {() => (
        <>
          {q.error && isNotImplemented(q.error) ? <NotOn /> : null}
          {q.error && !isNotImplemented(q.error) ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          <AccessBanner reason={access.reason} />
          {conflict ? <ConflictNotice onReload={() => { setConflict(false); void q.refetch(); }} /> : null}
          {q.isPending ? <PageSkeleton cards={2} /> : draft ? (
            <div className="grid gap-4 xl:grid-cols-2">
              <Section title={t('patrol.settings')}>
                <div className="grid gap-4">
                  <ToggleRow label={t('patrol.enabled')} hint={t('patrol.enabledHint')} checked={draft.enabled} disabled={dis} onChange={(v) => setDraft({ ...draft, enabled: v })} testId="patrol-enabled" />
                  <Field label={t('patrol.guardZone')} hint={t('patrol.guardZoneHint')}>{(p) => <Select id={p.id} value={draft.guard_zone_id ?? 'none'} disabled={dis || !draft.enabled} onValueChange={(v) => setDraft({ ...draft, guard_zone_id: v === 'none' ? null : v })} options={[{ value: 'none', label: '—' }, ...zoneOpts]} className="w-full" />}</Field>
                  <div className="grid gap-4 sm:grid-cols-3">
                    {num('round_interval_min', 15, 240, t('patrol.round'), t('patrol.roundHint'))}
                    {num('sleeping_min', 10, 60, t('patrol.sleeping'), t('patrol.sleepingHint'))}
                    {num('post_empty_min', 5, 120, t('patrol.postEmpty'), t('patrol.postEmptyHint'))}
                  </div>
                </div>
              </Section>
              <Section title={t('patrol.checkpoints', { n: draft.checkpoints.length })} description={t('patrol.checkpointsHint')} actions={!dis && draft.enabled ? <Button size="sm" variant="secondary" disabled={!zoneOpts.length} onClick={() => setDraft({ ...draft, checkpoints: [...draft.checkpoints, { name: t('patrol.cpN', { n: draft.checkpoints.length + 1 }), zone_id: zoneOpts.find((z) => !draft.checkpoints.some((c) => c.zone_id === z.value))?.value ?? '' }] })} data-testid="patrol-add"><Plus aria-hidden />{t('patrol.add')}</Button> : undefined}>
                {!zoneOpts.length && !zones.isPending ? <EmptyState compact icon={<MapIcon />} title={t('patrol.noZones')} description={t('patrol.noZonesHint')} action={<Link className="text-xs underline" href={`/sites/${id}?tab=cameras`}>{t('patrol.openCameras')}</Link>} /> : !draft.checkpoints.length ? <EmptyState compact icon={<Footprints />} title={t('patrol.noCheckpoints')} description={t('patrol.noCheckpointsHint')} /> : (
                  <ol className="grid gap-2" data-testid="patrol-checkpoints">
                    {draft.checkpoints.map((c, i) => (
                      <li key={i} className="grid items-end gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1.5rem_1fr_1fr_auto]">
                        <span className="grid size-6 place-items-center rounded-full bg-accent text-xs font-medium text-primary tabular" aria-hidden>{i + 1}</span>
                        <Field label={t('patrol.cpName')} error={!c.name.trim() ? t('checklists.required') : undefined}>{(p) => <Input {...p} value={c.name} maxLength={80} disabled={dis} onChange={(e) => setDraft({ ...draft, checkpoints: draft.checkpoints.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />}</Field>
                        <Field label={t('patrol.cpZone')} error={draft.checkpoints.findIndex((x) => x.zone_id === c.zone_id) !== i ? t('patrol.dupe') : undefined}>{(p) => <Select id={p.id} value={c.zone_id} disabled={dis} onValueChange={(v) => setDraft({ ...draft, checkpoints: draft.checkpoints.map((x, j) => (j === i ? { ...x, zone_id: v } : x)) })} options={zoneOpts} className="w-full" />}</Field>
                        <IconButton label={t('patrol.remove', { name: c.name })} size="sm" variant="ghost" disabled={dis} onClick={() => setDraft({ ...draft, checkpoints: draft.checkpoints.filter((_, j) => j !== i) })}><Trash2 /></IconButton>
                      </li>
                    ))}
                  </ol>
                )}
                {draft.enabled && !draft.checkpoints.length ? <p role="alert" className="mt-2 text-xs text-warning">{t('patrol.needOne')}</p> : null}
              </Section>
            </div>
          ) : null}
          <SaveBar dirty={dirty} saving={save.isPending} disabled={dis || invalid} onSave={() => save.mutate()} onReset={reset} />
        </>
      )}
    </SitePage>
  );
}

// ---------------------------------------------------------------------------------------------------
// Bandwidth & budget mode (BL-21)
// ---------------------------------------------------------------------------------------------------
export function SiteBandwidth({ id }: { id: string }) {
  const t = useTranslations('siteExtras');
  const td = useTranslations('diagnostics');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const access = useWriteAccess('sites:write');
  const q = useBandwidth(id);
  const server = q.data ? { mode: q.data.mode, auto_step_down: q.data.auto_step_down, cap_alert_pct: q.data.cap_alert_pct, month_cap_gb: q.data.month_cap_gb ?? null } : undefined;
  const { draft, setDraft, dirty, reset } = useDraft(server);
  const onErr = useSaveHandlers(() => void q.refetch());
  const dis = !access.allowed || !!q.error;
  const save = useMutation({
    mutationFn: () => put('/sites/{id}/bandwidth-mode', { params: { id }, body: { mode: draft!.mode, auto_step_down: draft!.auto_step_down, cap_alert_pct: draft!.cap_alert_pct, ...(draft!.month_cap_gb ? { month_cap_gb: draft!.month_cap_gb } : {}) } }),
    onSuccess: (r) => { qc.setQueryData(['sites', id, 'bandwidth'], r); toast.success(t('bandwidth.saved')); },
    onError: onErr,
  });
  const d = q.data;
  const capPct = d?.month_cap_gb ? (d.month_projected_gb / d.month_cap_gb) * 100 : 0;
  const daily = (d?.daily ?? []).map((x) => ({ label: x.date.slice(5), gb: Math.round(x.gb * 10) / 10 }));
  return (
    <SitePage id={id} titleKey="bandwidth" descKey="bandwidth.desc" icon={<Gauge />}>
      {() => (
        <>
          {q.error && isNotImplemented(q.error) ? <NotOn /> : null}
          {q.error && !isNotImplemented(q.error) ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          <AccessBanner reason={access.reason} />
          {q.isPending ? <PageSkeleton cards={2} /> : d && draft ? (
            <>
              {d.month_cap_gb && d.month_projected_gb > d.month_cap_gb ? <div role="alert" className="mb-4 rounded-lg border border-warning/30 bg-warning-bg px-4 py-2.5 text-[13px] text-warning" data-testid="over-cap">{t('bandwidth.overCap', { projected: Math.round(d.month_projected_gb), cap: d.month_cap_gb })}</div> : null}
              <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Stat label={t('bandwidth.used')} value={`${Math.round(d.month_used_gb)} GB`} icon={<Gauge />} />
                <Stat label={t('bandwidth.projected')} value={`${Math.round(d.month_projected_gb)} GB`} emphasis={capPct > 100 ? 'danger' : capPct > d.cap_alert_pct ? 'warning' : undefined} />
                <Stat label={t('bandwidth.cap')} value={d.month_cap_gb ? `${d.month_cap_gb} GB` : '∞'} />
                <Stat label={t('bandwidth.uplink')} value={d.uplink_mbps_capacity ? `${d.uplink_mbps_capacity} Mbps` : '—'} hint={d.uplink_kbps_now != null ? t('bandwidth.now', { kbps: Math.round(d.uplink_kbps_now) }) : undefined} />
              </div>
              <div className="grid gap-4 xl:grid-cols-3">
                <Section className="xl:col-span-2" title={t('bandwidth.daily')}>
                  <AreaTrendChart data={daily} series={[{ key: 'gb', label: 'GB', color: 'var(--chart-1)' }]} label={t('bandwidth.dailyLabel', { used: Math.round(d.month_used_gb) })} height={220} emptyText={tc('notAvailable')} />
                </Section>
                <Section title={td('budgetMode')}>
                  <div className="grid gap-4">
                    <SegmentedControl value={draft.mode} onValueChange={(v) => setDraft({ ...draft, mode: v })} label={td('budgetMode')} options={(['normal', 'saver', 'event_only'] as const).map((m) => ({ value: m, label: td(`modes.${m}`) }))} />
                    <p className="text-xs text-muted-foreground" data-testid="mode-explain">{t(`bandwidth.explain.${draft.mode}`)}</p>
                    {d.last_speed_test.recommended_mode ? <p className="text-xs text-info">{td('recommended', { mode: td(`modes.${d.last_speed_test.recommended_mode}`) })} · {t('bandwidth.speed', { up: d.last_speed_test.up_mbps ?? '—', down: d.last_speed_test.down_mbps ?? '—' })}</p> : null}
                    <ToggleRow label={t('bandwidth.autoStep')} hint={t('bandwidth.autoStepHint')} checked={draft.auto_step_down} disabled={dis} onChange={(v) => setDraft({ ...draft, auto_step_down: v })} />
                    <Field label={t('bandwidth.capField')} hint={t('bandwidth.capHint')}>{(p) => <Input {...p} type="number" min={1} max={100000} value={draft.month_cap_gb ?? ''} disabled={dis} onChange={(e) => setDraft({ ...draft, month_cap_gb: e.target.value ? Math.max(1, Number(e.target.value)) : null })} />}</Field>
                    <div className="grid gap-2">
                      <span className="text-[13px] font-medium">{t('bandwidth.alertAt', { pct: draft.cap_alert_pct })}</span>
                      <Slider min={50} max={100} step={5} value={[draft.cap_alert_pct]} disabled={dis} onValueChange={(v) => setDraft({ ...draft, cap_alert_pct: v[0] ?? 80 })} thumbLabel={t('bandwidth.alertLabel')} />
                    </div>
                    {d.month_cap_gb ? <Progress value={d.month_used_gb} max={d.month_cap_gb} label={t('bandwidth.used')} tone={capPct > 100 ? 'danger' : capPct > d.cap_alert_pct ? 'warning' : 'brand'} /> : null}
                  </div>
                </Section>
              </div>
            </>
          ) : null}
          <SaveBar dirty={dirty} saving={save.isPending} disabled={dis} onSave={() => save.mutate()} onReset={reset} />
        </>
      )}
    </SitePage>
  );
}

// ---------------------------------------------------------------------------------------------------
// Placement scores (BL-36)
// ---------------------------------------------------------------------------------------------------
interface PRow { id: string; name: string; pack: string; result: string; reasons: string; override: boolean; scoredAt: string }

export function SitePlacement({ id }: { id: string }) {
  const t = useTranslations('siteExtras');
  const tc = useTranslations('cfgCommon');
  const locale = useLocale();
  const router = useRouter();
  const q = usePlacement(id);
  const rows = useMemo<PRow[]>(() => (q.data ?? []).map((p) => ({ id: p.camera_id, name: p.camera_name, pack: p.pack, result: p.result, override: p.override, scoredAt: p.scored_at, reasons: p.reasons.map((r) => (locale === 'ta' && r.ta ? r.ta : r.en)).join(' · ') })), [q.data, locale]);
  const n = (r: string) => rows.filter((x) => x.result === r).length;
  const h = useMemo(() => gridColumnHelper<PRow>(), []);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => <Link href={`/cameras/${c.row.original.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link> }),
    h.accessor('pack', { id: 'pack', filterFn: 'inSet', cell: (c) => <Badge tone="outline" size="sm">{c.getValue()}</Badge> }),
    h.accessor('result', { id: 'result', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue() === 'pass' ? 'ok' : c.getValue() === 'warn' ? 'warning' : 'failed'} label={t(`placement.r.${c.getValue()}`)} size="sm" /> }),
    h.accessor('reasons', { id: 'reasons', cell: (c) => <span className="text-xs text-muted-foreground">{c.getValue() || '—'}</span> }),
    h.accessor('override', { id: 'override', cell: (c) => (c.getValue() ? <Badge tone="info" size="sm">{t('placement.overridden')}</Badge> : null) }),
    h.accessor('scoredAt', { id: 'scoredAt', cell: (c) => <Time value={c.getValue()} mode="relative" className="text-xs" /> }),
  ], [h, t]);
  const info: Record<string, GridColumnInfo<PRow>> = { name: { label: tc('camera'), pinned: true }, pack: { label: t('placement.pack') }, result: { label: t('placement.result') }, reasons: { label: t('placement.reasons') }, override: { label: t('placement.override') }, scoredAt: { label: t('placement.scored'), align: 'end' } };
  return (
    <SitePage id={id} titleKey="placement" descKey="placement.desc" icon={<LayoutDashboard />}>
      {() => (
        <>
          {q.error && isNotImplemented(q.error) ? <NotOn /> : null}
          <div className="mb-4 grid gap-3 lg:grid-cols-[1fr_auto]">
            <div className="grid grid-cols-3 gap-3">
              <Stat label={t('placement.r.pass')} value={n('pass')} loading={q.isPending} emphasis="good" />
              <Stat label={t('placement.r.warn')} value={n('warn')} loading={q.isPending} emphasis={n('warn') ? 'warning' : undefined} />
              <Stat label={t('placement.r.fail')} value={n('fail')} loading={q.isPending} emphasis={n('fail') ? 'danger' : undefined} />
            </div>
            <div className="rounded-xl border border-border bg-surface p-3">
              <DonutChart label={t('placement.chart', { pass: n('pass'), total: rows.length })} loading={q.isPending} size={112} emptyText={t('placement.empty')} centerValue={`${n('pass')}/${rows.length}`} centerLabel={t('placement.r.pass')} data={[
                { key: 'pass', label: t('placement.r.pass'), value: n('pass'), color: 'var(--success)' },
                { key: 'warn', label: t('placement.r.warn'), value: n('warn'), color: 'var(--chart-high)' },
                { key: 'fail', label: t('placement.r.fail'), value: n('fail'), color: 'var(--chart-critical)' },
              ]} />
            </div>
          </div>
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => `${r.id}-${r.pack}`}
            label={t('placement.title')}
            urlKey="pl"
            csvName="placement-scores"
            loading={q.isPending}
            error={q.error && !isNotImplemented(q.error) ? q.error : null}
            onRetry={() => void q.refetch()}
            emptyTitle={t('placement.empty')}
            emptyDescription={t('placement.emptyHint')}
            onRowClick={(r) => router.push(`/cameras/${r.id}/zones`)}
            facets={[
              { columnId: 'result', label: t('placement.result'), options: ['pass', 'warn', 'fail'].map((r) => ({ value: r, label: t(`placement.r.${r}`) })) },
              { columnId: 'pack', label: t('placement.pack'), options: [...new Set(rows.map((r) => r.pack))].map((p) => ({ value: p, label: p })) },
            ]}
          />
        </>
      )}
    </SitePage>
  );
}

// ---------------------------------------------------------------------------------------------------
// Floor plan & camera map
// ---------------------------------------------------------------------------------------------------
interface Marker { x: number; y: number; angle: number }
type Plan = { width_m: number; depth_m: number; markers: Record<string, Marker> };

function readPlan(address: unknown): Plan {
  const fp = asRecord(asRecord(Array.isArray(address) ? address[0] : address).floor_plan);
  const markers: Record<string, Marker> = {};
  for (const [k, v] of Object.entries(asRecord(fp.markers))) {
    const r = asRecord(v);
    markers[k] = { x: asNumber(r.x) ?? 0.5, y: asNumber(r.y) ?? 0.5, angle: asNumber(r.angle) ?? 0 };
  }
  return { width_m: asNumber(fp.width_m) ?? 12, depth_m: asNumber(fp.depth_m) ?? 8, markers };
}

export function SiteFloorPlan({ id }: { id: string }) {
  const t = useTranslations('siteExtras');
  const qc = useQueryClient();
  const access = useWriteAccess('sites:write');
  const site = useSite(id);
  const cams = useCameraList(id);
  const scores = usePlacement(id);
  const server = site.data ? readPlan(site.data.address) : undefined;
  const { draft, setDraft, dirty, reset } = useDraft(server);
  const [sel, setSel] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const onErr = useSaveHandlers(() => setConflict(true));
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const dis = !access.allowed;
  const save = useMutation({
    mutationFn: () => {
      const prev = asRecord(Array.isArray(site.data?.address) ? site.data?.address[0] : site.data?.address);
      return patch('/sites/{id}', { params: { id }, headers: ifMatch(site.data?.config_version), body: { address: bodyObject({ ...prev, floor_plan: draft }) } });
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['sites', id] }); toast.success(t('floor.saved')); },
    onError: onErr,
  });
  const resultOf = (camId: string) => (scores.data ?? []).filter((s) => s.camera_id === camId).reduce<string | null>((w, s) => (s.result === 'fail' || w === 'fail' ? 'fail' : s.result === 'warn' || w === 'warn' ? 'warn' : s.result), null);
  const color = (camId: string) => ({ fail: 'var(--chart-critical)', warn: 'var(--chart-high)', pass: 'var(--success)' })[resultOf(camId) ?? ''] ?? 'var(--chart-1)';
  const place = (camId: string, m: Partial<Marker>) => draft && setDraft({ ...draft, markers: { ...draft.markers, [camId]: { ...(draft.markers[camId] ?? { x: 0.5, y: 0.5, angle: 0 }), ...m } } });
  const toPt = (e: PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const onKey = (camId: string, e: KeyboardEvent) => {
    const m = draft?.markers[camId];
    if (!m || dis) return;
    const s = e.shiftKey ? 0.05 : 0.01;
    const map: Record<string, Partial<Marker>> = { ArrowLeft: { x: Math.max(0, m.x - s) }, ArrowRight: { x: Math.min(1, m.x + s) }, ArrowUp: { y: Math.max(0, m.y - s) }, ArrowDown: { y: Math.min(1, m.y + s) }, r: { angle: (m.angle + 15) % 360 }, R: { angle: (m.angle + 345) % 360 } };
    if (map[e.key]) { e.preventDefault(); place(camId, map[e.key]!); }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); const { [camId]: _x, ...rest } = draft!.markers; setDraft({ ...draft!, markers: rest }); setSel(null); }
  };
  const placed = (cams.data ?? []).filter((c) => draft?.markers[c.id!]);
  const unplaced = (cams.data ?? []).filter((c) => !draft?.markers[c.id!]);
  const aspect = draft ? draft.depth_m / draft.width_m : 0.66;
  return (
    <SitePage id={id} titleKey="floor" descKey="floor.desc" icon={<MapIcon />}>
      {() => (
        <>
          <AccessBanner reason={access.reason} />
          {conflict ? <ConflictNotice onReload={() => { setConflict(false); void site.refetch(); }} /> : null}
          {!draft ? <PageSkeleton cards={1} /> : (
            <div className="grid gap-4 xl:grid-cols-[1fr_18rem]">
              <div className="grid content-start gap-2">
                <div className="relative w-full overflow-hidden rounded-xl border border-border bg-surface-2" style={{ aspectRatio: `${1 / aspect}` }}>
                  <svg ref={svg} viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full touch-none" role="application" aria-label={t('floor.canvas')} data-testid="floor-canvas"
                    onPointerMove={(e) => drag && place(drag, toPt(e))} onPointerUp={() => setDrag(null)} onPointerLeave={() => setDrag(null)}>
                    <defs><pattern id="fp-grid" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M10 0H0V10" fill="none" stroke="var(--chart-grid)" strokeWidth="0.2" /></pattern></defs>
                    <rect width="100" height="100" fill="url(#fp-grid)" />
                    <rect x="0.5" y="0.5" width="99" height="99" fill="none" stroke="var(--border-strong)" strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
                    {placed.map((c) => {
                      const m = draft.markers[c.id!]!;
                      const a = (m.angle * Math.PI) / 180;
                      const spread = 0.5;
                      const r = 18;
                      const p1 = [m.x * 100 + r * Math.cos(a - spread), m.y * 100 + r * Math.sin(a - spread)];
                      const p2 = [m.x * 100 + r * Math.cos(a + spread), m.y * 100 + r * Math.sin(a + spread)];
                      return (
                        <g key={c.id}>
                          <path d={`M${m.x * 100} ${m.y * 100} L${p1[0]} ${p1[1]} L${p2[0]} ${p2[1]} Z`} fill={color(c.id!)} opacity={sel === c.id ? 0.35 : 0.18} />
                          <circle cx={m.x * 100} cy={m.y * 100} r={2.2} fill={color(c.id!)} stroke={sel === c.id ? 'var(--foreground)' : 'var(--surface)'} strokeWidth={0.6} vectorEffect="non-scaling-stroke"
                            tabIndex={0} role="button" aria-label={t('floor.marker', { name: c.name ?? '', x: Math.round(m.x * draft.width_m), y: Math.round(m.y * draft.depth_m), angle: m.angle })}
                            className="cursor-grab outline-none focus-visible:stroke-[var(--ring)]"
                            onPointerDown={(e) => { if (dis) return; (e.target as Element).setPointerCapture?.(e.pointerId); setDrag(c.id!); setSel(c.id!); }}
                            onFocus={() => setSel(c.id!)} onKeyDown={(e) => onKey(c.id!, e)} />
                        </g>
                      );
                    })}
                  </svg>
                  {placed.map((c) => {
                    const m = draft.markers[c.id!]!;
                    return <span key={c.id} className="pointer-events-none absolute -translate-x-1/2 translate-y-2 whitespace-nowrap rounded bg-surface/90 px-1 text-[10px] font-medium shadow-sm" style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%` }} aria-hidden>{c.name}</span>;
                  })}
                </div>
                <p className="text-xs text-muted-foreground">{t('floor.hint')}</p>
              </div>
              <div className="grid content-start gap-4">
                <Section title={t('floor.size')}>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={t('floor.width')}>{(p) => <Input {...p} type="number" min={2} max={500} value={draft.width_m} disabled={dis} onChange={(e) => setDraft({ ...draft, width_m: Math.min(500, Math.max(2, Number(e.target.value) || 2)) })} />}</Field>
                    <Field label={t('floor.depth')}>{(p) => <Input {...p} type="number" min={2} max={500} value={draft.depth_m} disabled={dis} onChange={(e) => setDraft({ ...draft, depth_m: Math.min(500, Math.max(2, Number(e.target.value) || 2)) })} />}</Field>
                  </div>
                </Section>
                <Section title={t('floor.unplaced', { n: unplaced.length })}>
                  {cams.isPending ? <SkeletonRows rows={2} /> : !unplaced.length ? <p className="text-xs text-muted-foreground">{t('floor.allPlaced')}</p> : (
                    <ul className="grid gap-1.5" data-testid="unplaced">
                      {unplaced.map((c, i) => (
                        <li key={c.id} className="flex items-center justify-between gap-2 text-[13px]">
                          <span className="truncate">{c.name}</span>
                          <Button size="xs" variant="secondary" disabled={dis} onClick={() => { place(c.id!, { x: 0.15 + ((i * 0.17) % 0.7), y: 0.5, angle: 0 }); setSel(c.id!); }}>{t('floor.place')}</Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
                {sel && draft.markers[sel] ? (
                  <Section title={cams.data?.find((c) => c.id === sel)?.name ?? ''}>
                    <div className="grid gap-3">
                      <div className="grid gap-1.5">
                        <span className="text-xs font-medium">{t('floor.angle', { deg: draft.markers[sel]!.angle })}</span>
                        <Slider min={0} max={345} step={15} value={[draft.markers[sel]!.angle]} disabled={dis} onValueChange={(v) => place(sel, { angle: v[0] ?? 0 })} thumbLabel={t('floor.angleLabel')} />
                      </div>
                      <div className="flex gap-2">
                        <Button size="xs" variant="ghost" disabled={dis} onClick={() => place(sel, { angle: (draft.markers[sel]!.angle + 90) % 360 })}><RotateCw aria-hidden />{t('floor.rotate')}</Button>
                        <Button size="xs" variant="ghost" disabled={dis} onClick={() => { const { [sel]: _x, ...rest } = draft.markers; setDraft({ ...draft, markers: rest }); setSel(null); }}><Trash2 aria-hidden />{t('floor.unplace')}</Button>
                      </div>
                      {resultOf(sel) ? <StatusBadge status={resultOf(sel) === 'pass' ? 'ok' : resultOf(sel) === 'warn' ? 'warning' : 'failed'} label={t(`placement.r.${resultOf(sel)}`)} size="sm" /> : null}
                    </div>
                  </Section>
                ) : null}
                <p className="text-[11px] text-faint">{t('floor.legend')}</p>
              </div>
            </div>
          )}
          <SaveBar dirty={dirty} saving={save.isPending} disabled={dis} onSave={() => save.mutate()} onReset={reset} />
        </>
      )}
    </SitePage>
  );
}

export { readPlan };

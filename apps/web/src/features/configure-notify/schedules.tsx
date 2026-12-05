'use client';
/**
 * Schedules: list (site / kind facets, weekly-hours mini chart, rules using each, delete with in-use 409)
 * and detail/edit (WeekEditor + special days, timezone, If-Match / 412, P13 versions with restore).
 */
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { CalendarClock, Plus, Trash2 } from 'lucide-react';
import { ApiError, del, patch, post } from '@/lib/api/client';
import { asArray, asRecord, asString } from '@/lib/api/json';
import { useCrumb } from '@/components/shell/shell-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { ErrorState, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useRuleConfigs, useSchedule, useSchedules, useSiteList } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, ifMatch, isConflict, PageSkeleton, problemDetail, SaveBar, Section, useUrlTab, useWriteAccess } from '@/features/configure-shared/ui';
import { VersionHistory } from '@/features/configure-shared/versions';
import { compressSlots, expandWindows, PRESETS, SpecialDaysEditor, validateSlots, validSpecialDays, weeklyMinutes, WeekEditor, WeekOverview, type DaySlot, type SpecialDay, type Window } from '@/features/configure-shared/week-editor';

const KINDS = ['business_hours', 'after_hours', 'always', 'custom'] as const;
type Kind = (typeof KINDS)[number];

export const readWindows = (v: unknown): Window[] => asArray(v).map(asRecord).map((w) => ({ days: asArray(w.days).filter((d): d is number => typeof d === 'number'), start: asString(w.start), end: asString(w.end) }));
export const readExceptions = (v: unknown): SpecialDay[] => asArray(v).map(asRecord).map((e) => ({ date: asString(e.date), closed: e.closed === true, ...(typeof e.start === 'string' ? { start: e.start } : {}), ...(typeof e.end === 'string' ? { end: e.end } : {}) }));

interface Row { id: string; name: string; site: string; kind: string; hours: number; rules: number; updated: string | null; slots: DaySlot[] }

export function SchedulesList() {
  const t = useTranslations('schedules');
  const tc = useTranslations('cfgCommon');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('schedules:write');
  const q = useSchedules();
  const sites = useSiteList();
  const rules = useRuleConfigs();
  const [creating, setCreating] = useState(false);
  const rows = useMemo<Row[]>(() => (q.data ?? []).map((s) => {
    const slots = expandWindows(readWindows(s.windows));
    return { id: s.id ?? '', name: s.name ?? '', site: s.site_id ? sites.data?.find((x) => x.id === s.site_id)?.name ?? '—' : tc('tenantWide'), kind: s.kind ?? 'custom', hours: Math.round(weeklyMinutes(slots) / 60), rules: (rules.data ?? []).filter((r) => r.schedule_id === s.id).length, updated: s.updated_at ?? null, slots };
  }), [q.data, sites.data, rules.data, tc]);
  const remove = useMutation({
    mutationFn: (r: Row) => del('/schedules/{id}', { params: { id: r.id } }),
    onSuccess: (_x, r) => { void qc.invalidateQueries({ queryKey: ['schedules'] }); toast.success(t('deleted', { name: r.name })); },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 409 ? problemDetail(e) ?? t('inUse') : errMsg(e)),
  });
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
    h.accessor('site', { id: 'site', filterFn: 'inSet' }),
    h.accessor('kind', { id: 'kind', filterFn: 'inSet', cell: (c) => <Badge tone="outline" size="sm">{t(`kinds.${c.getValue()}`)}</Badge> }),
    h.accessor('hours', { id: 'hours', cell: (c) => <span className="flex items-center gap-2"><WeekOverview slots={c.row.original.slots} className="hidden w-28 md:grid" /><span className="tabular text-xs">{t('hoursWeek', { h: c.getValue() })}</span></span> }),
    h.accessor('rules', { id: 'rules', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
    h.accessor('updated', { id: 'updated', cell: (c) => <Time value={c.getValue()} mode="relative" className="text-xs" /> }),
    h.display({ id: 'actions', cell: (c) => (access.allowed ? (
      <ConfirmDialog trigger={<Button size="xs" variant="ghost" aria-label={t('deleteNamed', { name: c.row.original.name })} onClick={(e) => e.stopPropagation()}><Trash2 aria-hidden /></Button>} title={t('deleteTitle', { name: c.row.original.name })} description={c.row.original.rules ? t('deleteInUse', { count: c.row.original.rules }) : t('deleteDesc')} confirmLabel={tc('delete')} onConfirm={() => remove.mutateAsync(c.row.original)} />
    ) : null) }),
  ], [h, t, tc, access.allowed, remove]);
  const info: Record<string, GridColumnInfo<Row>> = { name: { label: tc('name'), pinned: true }, site: { label: tc('site') }, kind: { label: t('kind') }, hours: { label: t('hours') }, rules: { label: t('rules'), align: 'end' }, updated: { label: tc('updated'), align: 'end' }, actions: { label: tc('actions'), align: 'end', csv: () => '' } };
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={access.allowed ? <Button onClick={() => setCreating(true)} data-testid="add-schedule"><Plus aria-hidden />{t('add')}</Button> : undefined} />
      <AccessBanner reason={access.reason} />
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={t('title')}
        urlKey="sched"
        csvName="schedules"
        loading={q.isPending}
        error={q.error}
        onRetry={() => void q.refetch()}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        onRowClick={(r) => router.push(`/schedules/${r.id}`)}
        facets={[
          { columnId: 'kind', label: t('kind'), options: KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) })) },
          { columnId: 'site', label: tc('site'), options: [...new Set(rows.map((r) => r.site))].map((s) => ({ value: s, label: s })) },
        ]}
      />
      {creating ? <NewScheduleDialog onClose={() => setCreating(false)} /> : null}
    </>
  );
}

function NewScheduleDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('schedules');
  const tc = useTranslations('cfgCommon');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const sites = useSiteList();
  const [name, setName] = useState('');
  const [site, setSite] = useState('tenant');
  const [kind, setKind] = useState<Kind>('business_hours');
  const [err, setErr] = useState<string | null>(null);
  const preset = kind === 'always' ? PRESETS.always : kind === 'after_hours' ? PRESETS.night : PRESETS.shop;
  const create = useMutation({
    mutationFn: () => post('/schedules', { body: { name: name.trim(), kind, site_id: site === 'tenant' ? null : site, timezone: 'Asia/Kolkata', windows: compressSlots(preset) } }),
    onSuccess: (s) => { void qc.invalidateQueries({ queryKey: ['schedules'] }); toast.success(t('created', { name: name.trim() })); router.push(`/schedules/${s.id}`); },
    onError: (e) => (e instanceof ApiError && e.status === 409 ? setErr(t('nameTaken')) : toast.error(errMsg(e))),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('add')} description={t('addHint')} />
        <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return setErr(t('required')); create.mutate(); }}>
          <Field label={tc('name')} error={err ?? undefined}>{(p) => <Input {...p} value={name} maxLength={120} onChange={(e) => { setName(e.target.value); setErr(null); }} placeholder={t('namePlaceholder')} data-testid="schedule-name" />}</Field>
          <Field label={tc('site')}>{(p) => <Select id={p.id} value={site} onValueChange={setSite} options={[{ value: 'tenant', label: tc('tenantWide') }, ...(sites.data ?? []).map((s) => ({ value: s.id!, label: s.name ?? '' }))]} className="w-full" />}</Field>
          <Field label={t('kind')} hint={t(`kindHint.${kind}`)}>{(p) => <Select id={p.id} value={kind} onValueChange={(v) => setKind(v as Kind)} options={KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))} className="w-full" />}</Field>
          <DialogFooter><Button variant="ghost" type="button" onClick={onClose}>{tc('cancel')}</Button><Button type="submit" loading={create.isPending} data-testid="schedule-create">{tc('create')}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const TABS = ['hours', 'history'] as const;

export function ScheduleDetail({ id }: { id: string }) {
  const q = useSchedule(id);
  useCrumb(q.data?.name ?? null);
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <ScheduleEditor key={q.data.version ?? 0} s={q.data} reload={() => void q.refetch()} />;
}

function ScheduleEditor({ s, reload }: { s: NonNullable<ReturnType<typeof useSchedule>['data']>; reload: () => void }) {
  const t = useTranslations('schedules');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('schedules:write');
  const rules = useRuleConfigs();
  const [tab, setTab] = useUrlTab(TABS, 'hours');
  const init = { name: s.name ?? '', kind: (KINDS as readonly string[]).includes(s.kind ?? '') ? (s.kind as Kind) : 'custom', slots: expandWindows(readWindows(s.windows)), exceptions: readExceptions(s.exceptions) };
  const [f, setF] = useState(init);
  const [conflict, setConflict] = useState(false);
  const dirty = JSON.stringify(f) !== JSON.stringify(init);
  const issues = validateSlots(f.slots);
  const valid = !!f.name.trim() && !issues.length && validSpecialDays(f.exceptions);
  const save = useMutation({
    mutationFn: () => patch('/schedules/{id}', { params: { id: s.id! }, headers: ifMatch(s.version), body: { name: f.name.trim(), kind: f.kind, windows: compressSlots(f.slots), exceptions: f.exceptions.map((e) => ({ date: e.date, closed: e.closed, ...(e.closed ? {} : { start: e.start, end: e.end }) })) } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['schedules'] }); toast.success(t('saved')); },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const used = (rules.data ?? []).filter((r) => r.schedule_id === s.id).length;
  const dis = !access.allowed;
  return (
    <>
      <BackLink href="/schedules" label={t('title')} />
      <PageHeader title={s.name ?? ''} description={t('detailSubtitle', { count: used, tz: s.timezone ?? 'Asia/Kolkata' })} meta={<Badge tone="outline" size="sm">v{s.version ?? 1}</Badge>} />
      <AccessBanner reason={access.reason} />
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); reload(); }} /> : null}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4"><TabsTrigger value="hours">{t('tabs.hours')}</TabsTrigger><TabsTrigger value="history">{t('tabs.history')}</TabsTrigger></TabsList>
        <TabsContent value="hours" className="grid gap-4 xl:grid-cols-3">
          <div className="grid content-start gap-4 xl:col-span-2">
            <Section title={t('details')}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={tc('name')} error={!f.name.trim() ? t('required') : undefined}>{(p) => <Input {...p} value={f.name} maxLength={120} disabled={dis} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
                <Field label={t('kind')} hint={t(`kindHint.${f.kind}`)}>{(p) => <Select id={p.id} value={f.kind} disabled={dis} onValueChange={(v) => setF({ ...f, kind: v as Kind })} options={KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))} className="w-full" />}</Field>
              </div>
            </Section>
            <Section title={t('weekly')} description={t('weeklyHint')} icon={<CalendarClock />}>
              <WeekEditor value={f.slots} onChange={(v) => setF({ ...f, slots: v })} disabled={dis || f.kind === 'always'} testId="schedule-week" />
            </Section>
          </div>
          <div className="grid content-start gap-4">
            <Section title={t('overview')}>
              <WeekOverview slots={f.kind === 'always' ? PRESETS.always : f.slots} />
              <p className="mt-2 text-xs text-muted-foreground tabular">{t('hoursWeek', { h: Math.round(weeklyMinutes(f.kind === 'always' ? PRESETS.always : f.slots) / 60) })}</p>
            </Section>
            <Section title={t('exceptions')} description={t('exceptionsHint')}>
              <SpecialDaysEditor value={f.exceptions} onChange={(v) => setF({ ...f, exceptions: v })} disabled={dis} />
            </Section>
          </div>
        </TabsContent>
        <TabsContent value="history">
          <VersionHistory entityType="schedules" entityId={s.id ?? undefined} canRollback={access.allowed} invalidate={[['schedules']]} onRestored={() => reload()} rowTestId="schedule-version" />
        </TabsContent>
      </Tabs>
      <SaveBar dirty={dirty} saving={save.isPending} disabled={dis || !valid} onSave={() => save.mutate()} onReset={() => setF(init)} />
    </>
  );
}

'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations, useNow } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { AlertOctagon, ArrowLeft, Clock, FileText, Plus, ShieldAlert } from 'lucide-react';
import { api, get, listAll, patch, post } from '@/lib/api/client';
import { asRecord, asString } from '@/lib/api/json';
import type { Incident } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { EmptyState, ErrorState, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { parseAsString, useQueryState } from 'nuqs';
import { KeyValues, LabeledControl, NativeSelect, PanelCard, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { useAllTenants, useLookups } from '@/features/admin-shared/queries';

export const PRIORITIES = ['p1', 'p2', 'p3', 'p4'] as const;
export const STATUSES = ['open', 'investigating', 'identified', 'monitoring', 'resolved', 'closed'] as const;
export const SERVICES = ['gateway', 'notifier', 'stream-gateway', 'vision-worker', 'ai-brain', 'whatsapp', 'database', 'nats'] as const;
export const PRIORITY_TONE = { p1: 'danger', p2: 'warning', p3: 'info', p4: 'neutral' } as const;
const KEY = ['admin', 'incidents', 'all'] as const;
const HOUR = 3_600_000;

export const useAllIncidents = () => useQuery({ queryKey: KEY, queryFn: () => listAll((cursor) => get('/incidents', { query: { limit: 100, ...(cursor ? { cursor } : {}) } })), refetchInterval: 30_000 });
export const isOpen = (i: Incident) => i.status !== 'resolved' && i.status !== 'closed';
/** CERT-In needs reportable incidents within 6 hours of detection. */
export const certInDue = (i: Incident) => (i.cert_in_reportable && !i.cert_in_reported_at ? Date.parse(i.detected_at ?? i.started_at ?? i.created_at ?? '') + 6 * HOUR : null);

function PriorityBadge({ p }: { p: string | null | undefined }) {
  const v = (p ?? 'p3') as keyof typeof PRIORITY_TONE;
  return <Badge size="sm" tone={PRIORITY_TONE[v] ?? 'neutral'}>{v.toUpperCase()}</Badge>;
}

interface Row {
  id: string;
  title: string;
  priority: string;
  status: string;
  services: string;
  tenants: number;
  started: string;
  duration: number;
  certIn: boolean;
}

export function IncidentsView() {
  const t = useTranslations('platformIncidents');
  const f = useFormatter();
  const router = useRouter();
  const { can } = useMe();
  const q = useAllIncidents();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const rows = useMemo<Row[]>(
    () =>
      (q.data ?? []).map((i) => {
        const start = Date.parse(i.started_at ?? i.created_at ?? '') || now;
        const end = i.resolved_at ? Date.parse(i.resolved_at) : now;
        return { id: i.id ?? '', title: i.title ?? '', priority: i.priority ?? 'p3', status: i.status ?? 'open', services: (i.affected_services ?? []).join(', '), tenants: i.affected_tenant_ids?.length ?? 0, started: i.started_at ?? i.created_at ?? '', duration: Math.max(0, end - start), certIn: Boolean(i.cert_in_reportable) };
      }),
    [q.data, now],
  );
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const dur = (ms: number) => (ms < HOUR ? t('minutes', { n: Math.round(ms / 60_000) }) : t('hours', { n: Math.round(ms / HOUR) }));
  const columns = useMemo(
    () => [
      h.accessor('priority', { id: 'priority', filterFn: 'inSet', cell: (c) => <PriorityBadge p={c.getValue()} /> }),
      h.accessor('title', { id: 'title', cell: (c) => <span className="grid min-w-56 max-w-lg"><Link href={`/admin/incidents/${c.row.original.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link><span className="truncate font-mono text-2xs text-faint">{c.row.original.services}</span></span> }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={c.getValue() === 'resolved' || c.getValue() === 'closed' ? 'success' : 'warning'}>{t(`status.${c.getValue()}`)}</Badge> }),
      h.accessor('tenants', { id: 'tenants', cell: (c) => <span className="tabular">{c.getValue() ? f.number(c.getValue()) : t('allCustomersShort')}</span> }),
      h.accessor('started', { id: 'started', sortFn: 'datetime', cell: (c) => <Time value={c.getValue() || null} className="whitespace-nowrap text-xs" /> }),
      h.accessor('duration', { id: 'duration', cell: (c) => <span className="tabular whitespace-nowrap text-xs">{dur(c.getValue())}</span> }),
      h.accessor('certIn', { id: 'certIn', filterFn: 'inSet', cell: (c) => (c.getValue() ? <Badge size="sm" tone="gold">CERT-In</Badge> : null) }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [h, t, f],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    priority: { label: t('cols.priority') },
    title: { label: t('cols.title'), pinned: true },
    status: { label: t('cols.status') },
    tenants: { label: t('cols.tenants'), align: 'end' },
    started: { label: t('cols.started') },
    duration: { label: t('cols.duration'), align: 'end', csv: (r) => Math.round(r.duration / 60_000) },
    certIn: { label: t('cols.certIn'), csv: (r) => (r.certIn ? 'yes' : '') },
  };
  const open = (q.data ?? []).filter(isOpen);
  const resolved = (q.data ?? []).filter((i) => i.resolved_at && i.started_at);
  const mttr = resolved.length ? resolved.reduce((s, i) => s + (Date.parse(i.resolved_at!) - Date.parse(i.started_at!)), 0) / resolved.length : null;
  return (
    <div data-testid="platform-incidents">
      <PageHeader title={t('title')} description={t('subtitle')} actions={can('admin:incidents') ? <Link href="/admin/incidents/new" className={buttonVariants({ size: 'sm', variant: 'destructive' })}><Plus aria-hidden />{t('declare')}</Link> : null} />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3">
        <Stat label={t('stats.open')} icon={<AlertOctagon />} loading={q.isPending} value={f.number(open.length)} hint={t('stats.openHint', { n: open.filter((i) => i.priority === 'p1').length })} />
        <Stat label={t('stats.mttr')} icon={<Clock />} loading={q.isPending} value={mttr === null ? '—' : dur(mttr)} hint={t('stats.mttrHint', { n: resolved.length })} />
        <Stat label={t('stats.certIn')} icon={<ShieldAlert />} loading={q.isPending} value={f.number((q.data ?? []).filter((i) => certInDue(i) !== null).length)} hint={t('stats.certInHint')} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="inc"
          defaultSort="-started"
          pageSize={25}
          csvName="watchman-incidents"
          searchPlaceholder={t('search')}
          loading={q.isPending}
          error={q.error}
          onRetry={() => void q.refetch()}
          emptyTitle={t('empty')}
          onRowClick={(r) => router.push(`/admin/incidents/${r.id}`)}
          facets={[
            { columnId: 'priority', label: t('cols.priority'), options: PRIORITIES.map((p) => ({ value: p, label: p.toUpperCase() })) },
            { columnId: 'status', label: t('cols.status'), options: STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })) },
          ]}
        />
      </Card>
    </div>
  );
}

export const incidentSchema = z.object({
  title: z.string().trim().min(5, 'title').max(140, 'tooLong'),
  priority: z.enum(PRIORITIES),
  description: z.string().trim().max(2000, 'tooLong'),
  services: z.array(z.string()),
  tenant_ids: z.array(z.string()),
  cert_in_reportable: z.boolean(),
});

export function IncidentNew() {
  const t = useTranslations('platformIncidents');
  const tc = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const online = useOnline();
  const tenants = useAllTenants();
  type V = z.infer<typeof incidentSchema>;
  const form = useForm<V>({ resolver: zodResolver(incidentSchema), defaultValues: { title: '', priority: 'p2', description: '', services: [], tenant_ids: [], cert_in_reportable: false } });
  const priority = useWatch({ control: form.control, name: 'priority' });
  const e = form.formState.errors;
  const create = useMutation({
    mutationFn: (v: V) => api.admin.createIncident({ kind: 'platform', title: v.title, priority: v.priority, status: 'investigating', description: v.description || undefined, affected_services: v.services, affected_tenant_ids: v.tenant_ids, cert_in_reportable: v.cert_in_reportable } as never),
    onSuccess: (i) => {
      void qc.invalidateQueries({ queryKey: KEY });
      toast.success(t('declared'));
      router.push(`/admin/incidents/${i.id}`);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const err = (k: keyof V) => (e[k] ? t(`errors.${e[k]?.message === 'tooLong' ? 'tooLong' : k === 'title' ? 'title' : 'required'}`) : undefined);
  return (
    <div data-testid="incident-new" className="max-w-3xl">
      <Link href="/admin/incidents" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft aria-hidden className="size-3.5 rtl:rotate-180" />{t('back')}</Link>
      <PageHeader title={t('newTitle')} description={t('newSubtitle')} />
      <WriteGuard canWrite={can('admin:incidents')} className="mb-4" />
      <Card className="p-5">
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
          <Field label={t('fields.title')} error={err('title')}>{(p) => <Input {...p} {...form.register('title')} placeholder={t('fields.titlePh')} />}</Field>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">{t('cols.priority')}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              {PRIORITIES.map((p) => (
                <label key={p} className={cn('flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-sm', priority === p ? 'border-brand-line bg-accent' : 'border-border')}>
                  <input type="radio" value={p} {...form.register('priority')} className="mt-1 accent-[var(--primary)]" />
                  <span className="grid"><span className="font-medium">{p.toUpperCase()}</span><span className="text-xs text-muted-foreground">{t(`priorityHint.${p}`)}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label={t('fields.description')} hint={t('fields.descriptionHint')} error={err('description')}>{(p) => <Textarea {...p} rows={4} {...form.register('description')} />}</Field>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">{t('fields.services')}</legend>
            <div className="flex flex-wrap gap-2">
              {SERVICES.map((s) => (
                <label key={s} className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 font-mono text-xs">
                  <input type="checkbox" value={s} {...form.register('services')} className="accent-[var(--primary)]" />{s}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">{t('fields.tenants')}</legend>
            <span className="text-xs text-faint">{t('fields.tenantsHint')}</span>
            <div className="grid max-h-44 gap-1 overflow-y-auto rounded-md border border-border p-2 sm:grid-cols-2">
              {(tenants.data ?? []).map((x) => (
                <label key={x.id} className="flex items-center gap-2 text-sm"><input type="checkbox" value={x.id ?? ''} {...form.register('tenant_ids')} className="size-4 accent-[var(--primary)]" /><span className="truncate">{x.name}</span></label>
              ))}
            </div>
          </fieldset>
          <label className="flex items-start gap-2 rounded-lg border border-gold/30 bg-gold-muted p-3 text-sm">
            <input type="checkbox" {...form.register('cert_in_reportable')} className="mt-0.5 size-4 accent-[var(--primary)]" />
            <span className="grid"><span className="font-medium">{t('fields.certIn')}</span><span className="text-xs text-muted-foreground">{t('fields.certInHint')}</span></span>
          </label>
          <div className="flex justify-end gap-2">
            <Link href="/admin/incidents" className={buttonVariants({ variant: 'secondary' })}>{tc('cancel')}</Link>
            <Button type="submit" variant="destructive" loading={create.isPending} disabled={!online || !can('admin:incidents')} data-testid="incident-declare">{t('declare')}</Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

export const PM_SECTIONS = ['summary', 'impact', 'rootCause', 'detection', 'actions'] as const;
type Postmortem = Record<(typeof PM_SECTIONS)[number], string>;
export function latestPostmortem(entries: readonly { data?: unknown; at?: string | null }[]): Postmortem | null {
  const pm = [...entries].filter((x) => asString(asRecord(x.data).type) === 'postmortem').sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0];
  if (!pm) return null;
  const s = asRecord(asRecord(pm.data).sections);
  return Object.fromEntries(PM_SECTIONS.map((k) => [k, asString(s[k])])) as Postmortem;
}

export function IncidentDetail({ id }: { id: string }) {
  const t = useTranslations('platformIncidents');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:incidents') && online;
  const look = useLookups();
  const q = useAllIncidents();
  const inc = q.data?.find((x) => x.id === id);
  const [tab, setTab] = useQueryState('tab', parseAsString.withDefault('timeline'));
  const tl = useQuery({ queryKey: ['admin', 'incident-timeline', id], queryFn: async () => (await api.admin.incidentTimeline(id)).items, enabled: Boolean(inc) });
  const [status, setStatus] = useState<string>('');
  const [note, setNote] = useState('');
  const [noteErr, setNoteErr] = useState(false);
  const pmSaved = latestPostmortem(tl.data ?? []);
  const [pm, setPm] = useState<Postmortem | null>(null);
  const draft = pm ?? pmSaved ?? (Object.fromEntries(PM_SECTIONS.map((k) => [k, ''])) as Postmortem);
  const update = useMutation({
    mutationFn: async () => {
      const cur = inc?.status ?? 'open';
      const next = status || cur;
      if (next !== cur) await patch('/incidents/{id}', { params: { id }, body: { status: next as (typeof STATUSES)[number] } });
      await post('/incident-timeline', { body: { incident_id: id, kind: next !== cur ? 'status_change' : 'note', body: note.trim() || t('statusTo', { s: t(`status.${next}`) }), internal: true } });
    },
    onSuccess: () => {
      setNote('');
      setStatus('');
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ['admin', 'incident-timeline', id] });
      toast.success(t('updated'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const savePm = useMutation({
    mutationFn: () => post('/incident-timeline', { body: { incident_id: id, kind: 'note', body: t('pmSavedNote'), internal: true, data: { type: 'postmortem', sections: draft } as never } }),
    onSuccess: () => {
      setPm(null);
      void qc.invalidateQueries({ queryKey: ['admin', 'incident-timeline', id] });
      toast.success(t('pmSaved'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const certIn = useMutation({
    mutationFn: () => patch('/incidents/{id}', { params: { id }, body: { cert_in_reported_at: new Date().toISOString() } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: KEY }); toast.success(t('certInDone')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  if (q.isPending) return <div className="grid gap-3"><Skeleton className="h-10 w-80" /><Skeleton className="h-56 w-full" /></div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!inc) return <EmptyState title={t('notFound')} action={<Link href="/admin/incidents" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>{t('back')}</Link>} />;
  const open = isOpen(inc);
  const due = certInDue(inc);
  const timeline = [...(tl.data ?? [])].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const pmDirty = pm !== null && JSON.stringify(pm) !== JSON.stringify(pmSaved ?? Object.fromEntries(PM_SECTIONS.map((k) => [k, ''])));
  return (
    <div data-testid="incident-detail">
      <Link href="/admin/incidents" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft aria-hidden className="size-3.5 rtl:rotate-180" />{t('back')}</Link>
      <PageHeader
        title={inc.title ?? ''}
        description={inc.description ?? undefined}
        meta={<span className="flex flex-wrap gap-1.5"><PriorityBadge p={inc.priority} /><Badge size="sm" tone={open ? 'warning' : 'success'}>{t(`status.${inc.status ?? 'open'}`)}</Badge>{inc.cert_in_reportable ? <Badge size="sm" tone="gold">CERT-In</Badge> : null}</span>}
      />
      <WriteGuard canWrite={can('admin:incidents')} className="mb-4" />
      {due !== null ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-gold/40 bg-gold-muted px-4 py-3 text-sm">
          <ShieldAlert aria-hidden className="size-4 text-gold" />
          <span className="flex-1">{t('certInBanner')} <Time value={new Date(due).toISOString()} mode="relative" /></span>
          <Button size="sm" variant="secondary" disabled={!canWrite} loading={certIn.isPending} onClick={() => certIn.mutate()}>{t('markReported')}</Button>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_20rem]">
        <Tabs value={tab} onValueChange={(v) => void setTab(v)}>
          <TabsList aria-label={t('sections')}>
            <TabsTrigger value="timeline">{t('timeline')}</TabsTrigger>
            <TabsTrigger value="postmortem">{t('postmortem')}</TabsTrigger>
          </TabsList>
          <TabsContent value="timeline" className="grid gap-4">
            {open ? (
              <Card className="p-4">
                <form
                  noValidate
                  className="grid grid-cols-1 gap-3 sm:grid-cols-[12rem_1fr_auto] sm:items-start"
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    if (!status && note.trim().length < 3) return setNoteErr(true);
                    setNoteErr(false);
                    update.mutate();
                  }}
                >
                  <LabeledControl label={t('cols.status')} htmlFor="inc-status">
                    <NativeSelect id="inc-status" value={status || inc.status || 'open'} onChange={(ev) => setStatus(ev.target.value)} disabled={!canWrite}>
                      {STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
                    </NativeSelect>
                  </LabeledControl>
                  <Field label={t('update')} error={noteErr ? t('errors.note') : undefined}>
                    {(p) => <Textarea {...p} rows={2} value={note} onChange={(ev) => setNote(ev.target.value)} maxLength={2000} disabled={!canWrite} />}
                  </Field>
                  <Button type="submit" className="sm:mt-6" loading={update.isPending} disabled={!canWrite}>{t('post')}</Button>
                </form>
              </Card>
            ) : null}
            <PanelCard title={t('timeline')} query={tl}>
              {timeline.length ? (
                <ol className="grid gap-3 border-s border-border ps-4">
                  {timeline.map((x) => (
                    <li key={x.id} className="relative grid gap-0.5 text-sm">
                      <span aria-hidden className={cn('absolute -start-[21px] top-1.5 size-2.5 rounded-full border-2 border-surface', x.kind === 'status_change' ? 'bg-warning' : asString(asRecord(x.data).type) === 'postmortem' ? 'bg-primary' : 'bg-faint')} />
                      <span className="text-xs text-muted-foreground"><Time value={x.at ?? null} /> · {t.has(`kind.${x.kind}`) ? t(`kind.${x.kind}`) : x.kind}{x.internal ? ` · ${t('internal')}` : ''}</span>
                      <span>{x.body}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <EmptyState title={t('noTimeline')} />
              )}
            </PanelCard>
          </TabsContent>
          <TabsContent value="postmortem">
            <PanelCard title={t('postmortem')} description={t('pmHint')} icon={<FileText />} query={tl}>
              <form noValidate className="grid gap-4" onSubmit={(ev) => { ev.preventDefault(); savePm.mutate(); }} data-testid="postmortem-editor">
                {PM_SECTIONS.map((k) => (
                  <Field key={k} label={t(`pm.${k}`)} hint={t(`pmHints.${k}`)}>
                    {(p) => <Textarea {...p} rows={k === 'summary' ? 3 : 4} value={draft[k]} onChange={(ev) => setPm({ ...draft, [k]: ev.target.value })} disabled={!canWrite} />}
                  </Field>
                ))}
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {pmDirty ? <span className="me-auto text-xs text-warning">{t('unsaved')}</span> : null}
                  <Button type="button" variant="ghost" disabled={!pmDirty} onClick={() => setPm(null)}>{tc('reset')}</Button>
                  <Button type="submit" loading={savePm.isPending} disabled={!canWrite || !pmDirty || PM_SECTIONS.every((k) => !draft[k].trim())} data-testid="postmortem-save">{t('pmSave')}</Button>
                </div>
              </form>
            </PanelCard>
          </TabsContent>
        </Tabs>
        <PanelCard title={t('facts')}>
          <KeyValues
            cols={1}
            items={[
              { label: t('cols.started'), value: <Time value={inc.started_at ?? inc.created_at ?? null} /> },
              { label: t('detected'), value: <Time value={inc.detected_at ?? null} /> },
              { label: t('resolved'), value: inc.resolved_at ? <Time value={inc.resolved_at} /> : '—' },
              { label: t('fields.services'), value: (inc.affected_services ?? []).join(', ') || '—', mono: true },
              { label: t('cols.tenants'), value: inc.affected_tenant_ids?.length ? inc.affected_tenant_ids.map((x) => look.tenantName(x)).join(', ') : t('allCustomers') },
              { label: t('legalHold'), value: inc.legal_hold ? t('yes') : t('no') },
            ]}
          />
        </PanelCard>
      </div>
    </div>
  );
}

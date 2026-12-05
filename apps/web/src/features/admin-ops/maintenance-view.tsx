'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ArrowLeft, CalendarClock, Plus, Radio, Wrench } from 'lucide-react';
import { ApiError, patch, post } from '@/lib/api/client';
import type { Schemas } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { Countdown, LabeledControl, NativeSelect, ReasonDialog, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { useAllSites, useAllTenants, useLookups, useMaintenanceWindows } from '@/features/admin-shared/queries';

type Window = Schemas['MaintenanceWindows'];
export const MAX_HOURS = 72;
export const WINDOW_STATES = ['live', 'upcoming', 'ended', 'cancelled'] as const;
export type WindowState = (typeof WINDOW_STATES)[number];
const TONE: Record<WindowState, 'warning' | 'info' | 'neutral' | 'outline'> = { live: 'warning', upcoming: 'info', ended: 'neutral', cancelled: 'outline' };

export function windowState(w: Pick<Window, 'starts_at' | 'ends_at' | 'cancelled_at'>, now = Date.now()): WindowState {
  // ending a window before it starts cancels it (the API has no separate cancel call)
  if (w.cancelled_at || (w.starts_at && w.ends_at && Date.parse(w.ends_at) <= Date.parse(w.starts_at))) return 'cancelled';
  if (w.ends_at && Date.parse(w.ends_at) <= now) return 'ended';
  if (w.starts_at && Date.parse(w.starts_at) > now) return 'upcoming';
  return 'live';
}

export const maintenanceSchema = z
  .object({
    tenant_id: z.string().min(1, 'tenant'),
    site_id: z.string(),
    starts_at: z.string().min(1, 'required'),
    ends_at: z.string().min(1, 'required'),
    reason: z.string().trim().min(5, 'reason').max(500, 'tooLong'),
    allow_critical: z.boolean(),
  })
  .refine((v) => !v.starts_at || !v.ends_at || Date.parse(v.ends_at) > Date.parse(v.starts_at), { path: ['ends_at'], message: 'range' })
  .refine((v) => !v.starts_at || !v.ends_at || Date.parse(v.ends_at) - Date.parse(v.starts_at) <= MAX_HOURS * 3_600_000, { path: ['ends_at'], message: 'maxWindow' });

interface Row {
  id: string;
  tenant: string;
  site: string;
  starts: string;
  ends: string;
  hours: number;
  state: WindowState;
  reason: string;
  critical: boolean;
  raw: Window;
}

function useEndNow() {
  const qc = useQueryClient();
  const t = useTranslations('maintenanceAdmin');
  return useMutation({
    mutationFn: (w: Window) => patch('/maintenance-windows/{id}', { params: { id: w.id ?? '' }, body: { ends_at: w.starts_at && Date.parse(w.starts_at) > Date.now() ? w.starts_at : new Date().toISOString() }, headers: { 'If-Match': w.updated_at ?? '' } } as never),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['maintenance-windows'] });
      toast.success(t('ended'));
    },
  });
}

export function MaintenanceView() {
  const t = useTranslations('maintenanceAdmin');
  const f = useFormatter();
  const now = useNow({ updateInterval: 5_000 }).getTime();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:maintenance') && online;
  const q = useMaintenanceWindows();
  const look = useLookups();
  const sites = useAllSites();
  const end = useEndNow();
  const siteName = useMemo(() => new Map((sites.data ?? []).map((s) => [s.id ?? '', s.name ?? ''])), [sites.data]);
  const rows = useMemo<Row[]>(
    () =>
      (q.data ?? []).map((w) => ({
        id: w.id ?? '',
        tenant: look.tenantName(w.tenant_id),
        site: w.site_id ? (siteName.get(w.site_id) ?? w.site_id.slice(0, 8)) : '',
        starts: w.starts_at ?? '',
        ends: w.ends_at ?? '',
        hours: w.starts_at && w.ends_at ? Math.round(((Date.parse(w.ends_at) - Date.parse(w.starts_at)) / 3_600_000) * 10) / 10 : 0,
        state: windowState(w, now),
        reason: w.reason ?? '',
        critical: w.allow_critical !== false,
        raw: w,
      })),
    [q.data, look, siteName, now],
  );
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('state', { id: 'state', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={TONE[c.getValue()]}>{c.getValue() === 'live' ? <Radio aria-hidden className="size-3" /> : null}{t(`state.${c.getValue()}`)}</Badge> }),
      h.accessor('tenant', { id: 'tenant', filterFn: 'inSet', cell: (c) => <span className="grid min-w-44"><span className="font-medium">{c.getValue()}</span><span className="text-xs text-muted-foreground">{c.row.original.site || t('allSites')}</span></span> }),
      h.accessor('starts', { id: 'starts', sortFn: 'datetime', cell: (c) => <Time value={c.getValue() || null} className="whitespace-nowrap text-xs" /> }),
      h.accessor('ends', {
        id: 'ends',
        sortFn: 'datetime',
        cell: (c) => (
          <span className="grid whitespace-nowrap text-xs">
            <Time value={c.getValue() || null} />
            {c.row.original.state === 'live' ? <Countdown to={c.getValue()} className="text-2xs text-warning" /> : null}
          </span>
        ),
      }),
      h.accessor('hours', { id: 'hours', cell: (c) => <span className="tabular text-xs">{t('hours', { n: f.number(c.getValue()) })}</span> }),
      h.accessor('reason', { id: 'reason', cell: (c) => <span className="line-clamp-2 max-w-80 text-xs">{c.getValue()}</span> }),
      h.accessor('critical', { id: 'critical', cell: (c) => <span className="text-xs text-muted-foreground">{c.getValue() ? t('criticalAllowed') : t('criticalHeld')}</span> }),
      h.display({
        id: 'act',
        cell: (c) =>
          c.row.original.state === 'live' || c.row.original.state === 'upcoming' ? (
            <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} role="presentation">
              <ReasonDialog
                trigger={<Button size="sm" variant="secondary" disabled={!canWrite}>{c.row.original.state === 'live' ? t('endNow') : t('cancel')}</Button>}
                title={t('endTitle', { tenant: c.row.original.tenant })}
                description={t('endBody')}
                confirmLabel={t('endConfirm')}
                requireReason={false}
                testId="maintenance-end"
                onConfirm={() => end.mutateAsync(c.row.original.raw)}
              />
            </div>
          ) : null,
      }),
    ],
    [h, t, f, canWrite, end],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    state: { label: t('cols.state') },
    tenant: { label: t('cols.tenant'), pinned: true },
    starts: { label: t('cols.starts') },
    ends: { label: t('cols.ends') },
    hours: { label: t('cols.length'), align: 'end' },
    reason: { label: t('cols.reason') },
    critical: { label: t('cols.critical') },
    act: { label: t('cols.actions'), csv: () => '' },
  };
  const live = rows.filter((r) => r.state === 'live');
  const next = rows.filter((r) => r.state === 'upcoming').sort((a, b) => a.starts.localeCompare(b.starts))[0];
  return (
    <div data-testid="maintenance">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={can('admin:maintenance') ? <Link href="/admin/maintenance/new" className={buttonVariants({ size: 'sm' })}><Plus aria-hidden />{t('schedule')}</Link> : null}
      />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3">
        <Stat label={t('stats.live')} icon={<Wrench />} loading={q.isPending} value={f.number(live.length)} hint={live.length ? live.map((r) => r.tenant).slice(0, 2).join(', ') : t('stats.none')} emphasis={live.length > 0 ? 'warning' : undefined} />
        <Stat label={t('stats.upcoming')} icon={<CalendarClock />} loading={q.isPending} value={f.number(rows.filter((r) => r.state === 'upcoming').length)} hint={next ? t('stats.next', { tenant: next.tenant, when: f.relativeTime(new Date(next.starts), now) }) : t('stats.none')} />
        <Stat label={t('stats.hours')} icon={<CalendarClock />} loading={q.isPending} value={f.number(rows.filter((r) => r.state !== 'cancelled' && Date.parse(r.starts) > now - 30 * 86_400_000).reduce((s, r) => s + r.hours, 0), { maximumFractionDigits: 0 })} hint={t('stats.hoursHint')} />
      </section>
      <p className="mb-3 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground">{t('safety')}</p>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="mw"
          defaultSort="-starts"
          pageSize={25}
          csvName="watchman-maintenance"
          searchPlaceholder={t('search')}
          loading={q.isPending}
          error={q.error}
          onRetry={() => void q.refetch()}
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          facets={[
            { columnId: 'state', label: t('cols.state'), options: WINDOW_STATES.map((s) => ({ value: s, label: t(`state.${s}`) })) },
            { columnId: 'tenant', label: t('cols.tenant'), options: [...new Set(rows.map((r) => r.tenant))].sort().map((x) => ({ value: x, label: x })) },
          ]}
        />
      </Card>
    </div>
  );
}

/** `datetime-local` value for a Date in the viewer's zone. */
export const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function MaintenanceNew() {
  const t = useTranslations('maintenanceAdmin');
  const tc = useTranslations('common');
  const f = useFormatter();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const online = useOnline();
  const tenants = useAllTenants();
  const sites = useAllSites();
  const existing = useMaintenanceWindows();
  const [start] = useState(() => {
    const d = new Date(Date.now() + 2 * 3_600_000);
    d.setMinutes(0, 0, 0);
    return d;
  });
  type In = z.input<typeof maintenanceSchema>;
  type Out = z.output<typeof maintenanceSchema>;
  const form = useForm<In, unknown, Out>({
    resolver: zodResolver(maintenanceSchema),
    defaultValues: { tenant_id: '', site_id: '', starts_at: toLocalInput(start), ends_at: toLocalInput(new Date(start.getTime() + 2 * 3_600_000)), reason: '', allow_critical: true },
  });
  const e = form.formState.errors;
  const tenantId = useWatch({ control: form.control, name: 'tenant_id' });
  const s = useWatch({ control: form.control, name: 'starts_at' });
  const en = useWatch({ control: form.control, name: 'ends_at' });
  const allowCritical = useWatch({ control: form.control, name: 'allow_critical' });
  const hours = s && en ? (Date.parse(en) - Date.parse(s)) / 3_600_000 : 0;
  const tenantSites = (sites.data ?? []).filter((x) => x.tenant_id === tenantId);
  const overlap = (existing.data ?? []).filter((w) => w.tenant_id === tenantId && !w.cancelled_at && s && en && Date.parse(w.starts_at ?? '') < Date.parse(en) && Date.parse(w.ends_at ?? '') > Date.parse(s));
  const create = useMutation({
    mutationFn: (v: Out) => post('/maintenance-windows', { body: { tenant_id: v.tenant_id, site_id: v.site_id || null, starts_at: new Date(v.starts_at).toISOString(), ends_at: new Date(v.ends_at).toISOString(), reason: v.reason, allow_critical: v.allow_critical } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['maintenance-windows'] });
      toast.success(t('scheduled'));
      router.push('/admin/maintenance');
    },
    onError: (err) => (err instanceof ApiError && err.status === 422 ? form.setError('ends_at', { message: 'server' }) : toast.error(errMsg(err))),
  });
  const msg = (k: keyof Out) => {
    const m = e[k]?.message;
    if (!m) return undefined;
    return t(`errors.${m === 'server' ? 'server' : m === 'maxWindow' ? 'maxWindow' : m === 'range' ? 'range' : m === 'reason' ? 'reason' : m === 'tooLong' ? 'tooLong' : m === 'tenant' ? 'tenant' : 'required'}`, { max: MAX_HOURS });
  };
  return (
    <div data-testid="maintenance-new" className="max-w-3xl">
      <Link href="/admin/maintenance" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft aria-hidden className="size-3.5 rtl:rotate-180" />{t('back')}</Link>
      <PageHeader title={t('newTitle')} description={t('newSubtitle')} />
      <WriteGuard canWrite={can('admin:maintenance')} className="mb-4" />
      <Card className="p-5">
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <LabeledControl label={t('cols.tenant')} htmlFor="mw-tenant">
                <NativeSelect id="mw-tenant" {...form.register('tenant_id')} aria-invalid={e.tenant_id ? true : undefined} aria-describedby={e.tenant_id ? 'mw-tenant-err' : undefined}>
                  <option value="">{t('pickTenant')}</option>
                  {(tenants.data ?? []).map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
                </NativeSelect>
              </LabeledControl>
              {e.tenant_id ? <p id="mw-tenant-err" className="text-xs text-destructive">{msg('tenant_id')}</p> : null}
            </div>
            <LabeledControl label={t('site')} htmlFor="mw-site">
              <NativeSelect id="mw-site" {...form.register('site_id')} disabled={!tenantId}>
                <option value="">{t('allSites')}</option>
                {tenantSites.map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
              </NativeSelect>
            </LabeledControl>
            <Field label={t('cols.starts')} error={msg('starts_at')}>{(p) => <Input {...p} type="datetime-local" {...form.register('starts_at')} />}</Field>
            <Field label={t('cols.ends')} error={msg('ends_at')} hint={hours > 0 && !e.ends_at ? t('length', { n: f.number(Math.round(hours * 10) / 10) }) : t('maxHint', { max: MAX_HOURS })}>{(p) => <Input {...p} type="datetime-local" {...form.register('ends_at')} />}</Field>
          </div>
          <Field label={t('cols.reason')} hint={t('reasonHint')} error={msg('reason')}>{(p) => <Textarea {...p} rows={3} {...form.register('reason')} placeholder={t('reasonPh')} />}</Field>
          <label className={cn('flex items-start gap-2 rounded-lg border p-3 text-sm', allowCritical ? 'border-border' : 'border-warning/40 bg-warning-bg')}>
            <input type="checkbox" {...form.register('allow_critical')} className="mt-0.5 size-4 accent-[var(--primary)]" />
            <span className="grid"><span className="font-medium">{t('allowCritical')}</span><span className="text-xs text-muted-foreground">{t('allowCriticalHint')}</span></span>
          </label>
          {overlap.length > 0 ? <ConflictNoticeInline text={t('overlap', { n: overlap.length })} /> : null}
          <div className="flex justify-end gap-2">
            <Link href="/admin/maintenance" className={buttonVariants({ variant: 'secondary' })}>{tc('cancel')}</Link>
            <Button type="submit" loading={create.isPending} disabled={!online || !can('admin:maintenance')} data-testid="maintenance-submit">{t('schedule')}</Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

function ConflictNoticeInline({ text }: { text: string }) {
  return <p role="status" className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">{text}</p>;
}

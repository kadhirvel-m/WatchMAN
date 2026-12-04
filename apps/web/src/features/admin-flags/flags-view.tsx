'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ArrowLeft, Flag, OctagonX, Plus, Trash2, Users } from 'lucide-react';
import { ApiError, del, get, listAll, patch, post } from '@/lib/api/client';
import type { FeatureFlag } from '@/lib/api/types';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Switch } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { ConflictNotice, KeyValues, LabeledControl, NativeSelect, PanelCard, ReasonDialog, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { useAllTenants, useLookups } from '@/features/admin-shared/queries';

const KEY = ['admin', 'flags', 'all'] as const;
export const ROLLOUT_STEPS = [0, 1, 5, 10, 25, 50, 100];
export const useAllFlags = () => useQuery({ queryKey: KEY, queryFn: () => listAll((cursor) => get('/feature-flags', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })) });

export const isGlobal = (f: FeatureFlag) => !f.tenant_id && !f.site_id;
export const overridesOf = (all: readonly FeatureFlag[], key: string | null | undefined) => all.filter((x) => x.key === key && x.tenant_id);

/** Optimistic flag patch with If-Match (row's updated_at) and an undo toast. */
function useFlagPatch() {
  const qc = useQueryClient();
  const t = useTranslations('flags');
  const tk = useTranslations('adminKit');
  const errMsg = useErrorMessage();
  const [conflict, setConflict] = useState(false);
  const m = useMutation({
    mutationFn: ({ flag, body }: { flag: FeatureFlag; body: { enabled?: boolean; rollout_percent?: number; description?: string; expires_at?: string | null }; undo?: boolean }) =>
      patch('/feature-flags/{id}', { params: { id: flag.id ?? '' }, body, headers: { 'If-Match': flag.updated_at ?? '' } }),
    onMutate: async ({ flag, body }) => {
      await qc.cancelQueries({ queryKey: KEY });
      const prev = qc.getQueryData<FeatureFlag[]>(KEY);
      qc.setQueryData<FeatureFlag[]>(KEY, (xs) => xs?.map((x) => (x.id === flag.id ? { ...x, ...body } : x)));
      return { prev };
    },
    onError: (e, _v, ctx) => {
      qc.setQueryData(KEY, ctx?.prev);
      if (e instanceof ApiError && e.status === 412) setConflict(true);
      else toast.error(errMsg(e));
    },
    onSuccess: (row, { flag, undo }) => {
      qc.setQueryData<FeatureFlag[]>(KEY, (xs) => xs?.map((x) => (x.id === row.id ? row : x)));
      if (undo) return;
      toast.success(t('saved', { key: flag.key ?? '' }), {
        action: { label: tk('undo'), onClick: () => m.mutate({ flag: row, body: { enabled: flag.enabled ?? false, rollout_percent: flag.rollout_percent ?? 100 }, undo: true }) },
      });
    },
  });
  return { ...m, conflict, clearConflict: () => { setConflict(false); void qc.invalidateQueries({ queryKey: KEY }); } };
}

interface Row {
  id: string;
  key: string;
  description: string;
  enabled: boolean;
  rollout: number;
  overrides: number;
  kill: boolean;
  expires: string;
  updated: string;
  flag: FeatureFlag;
}

export function FlagsView() {
  const t = useTranslations('flags');
  const f = useFormatter();
  const router = useRouter();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:flags') && online;
  const q = useAllFlags();
  const save = useFlagPatch();
  const [kill, setKill] = useState<FeatureFlag | null>(null);
  const all = useMemo(() => q.data ?? [], [q.data]);
  const rows = useMemo<Row[]>(
    () =>
      all.filter(isGlobal).map((x) => ({
        id: x.id ?? '',
        key: x.key ?? '',
        description: x.description ?? '',
        enabled: Boolean(x.enabled),
        rollout: x.rollout_percent ?? 100,
        overrides: overridesOf(all, x.key).length,
        kill: Boolean(x.is_kill_switch),
        expires: x.expires_at ?? '',
        updated: x.updated_at ?? '',
        flag: x,
      })),
    [all],
  );
  const toggle = (r: Row, v: boolean) => (r.kill ? setKill(r.flag) : save.mutate({ flag: r.flag, body: { enabled: v } }));
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('key', {
        id: 'key',
        cell: (c) => (
          <span className="grid min-w-48 max-w-md">
            <span className="flex items-center gap-1.5">
              <Link href={`/admin/flags/${c.row.original.id}`} className="font-mono text-[13px] font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link>
              {c.row.original.kill ? <Badge size="sm" tone="danger">{t('killSwitch')}</Badge> : null}
            </span>
            <span className="truncate text-xs text-faint">{c.row.original.description}</span>
          </span>
        ),
      }),
      h.accessor('enabled', {
        id: 'enabled',
        filterFn: 'inSet',
        cell: (c) => (
          <span onClick={(e) => e.stopPropagation()} className="inline-flex">
            <Switch checked={c.getValue()} disabled={!canWrite} onCheckedChange={(v) => toggle(c.row.original, v)} aria-label={t('toggle', { key: c.row.original.key })} />
          </span>
        ),
      }),
      h.accessor('rollout', {
        id: 'rollout',
        cell: (c) => (
          <span onClick={(e) => e.stopPropagation()} className="inline-flex">
            <NativeSelect size="sm" aria-label={t('rolloutFor', { key: c.row.original.key })} value={c.getValue()} disabled={!canWrite || !c.row.original.enabled} onChange={(e) => save.mutate({ flag: c.row.original.flag, body: { rollout_percent: Number(e.target.value) } })} className="w-24">
              {[...new Set([...ROLLOUT_STEPS, c.getValue()])].sort((a, b) => a - b).map((p) => <option key={p} value={p}>{p}%</option>)}
            </NativeSelect>
          </span>
        ),
      }),
      h.accessor('overrides', { id: 'overrides', cell: (c) => (c.getValue() ? <Badge size="sm" tone="info">{t('overridesN', { n: c.getValue() })}</Badge> : <span className="text-faint">—</span>) }),
      h.accessor('expires', { id: 'expires', sortFn: 'datetime', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="date" className="whitespace-nowrap text-xs" /> : <span className="text-faint">—</span>) }),
      h.accessor('updated', { id: 'updated', sortFn: 'datetime', cell: (c) => <Time value={c.getValue() || null} mode="relative" className="whitespace-nowrap text-xs text-muted-foreground" /> }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [h, t, canWrite],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    key: { label: t('cols.key'), pinned: true },
    enabled: { label: t('cols.enabled'), csv: (r) => (r.enabled ? 'on' : 'off') },
    rollout: { label: t('cols.rollout'), csv: (r) => r.rollout },
    overrides: { label: t('cols.overrides'), align: 'end' },
    expires: { label: t('cols.expires') },
    updated: { label: t('cols.updated') },
  };
  return (
    <div data-testid="flags">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <WriteGuard canWrite={can('admin:flags')} className="mb-4" />
      {save.conflict ? <ConflictNotice className="mb-4" onReload={save.clearConflict} /> : null}
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3">
        <Stat label={t('stats.on')} icon={<Flag />} loading={q.isPending} value={f.number(rows.filter((r) => r.enabled).length)} hint={t('stats.onHint', { n: rows.length })} />
        <Stat label={t('stats.partial')} icon={<Users />} loading={q.isPending} value={f.number(rows.filter((r) => r.enabled && r.rollout < 100).length)} hint={t('stats.partialHint')} />
        <Stat label={t('stats.kill')} icon={<OctagonX />} loading={q.isPending} value={f.number(rows.filter((r) => r.kill && r.enabled).length)} hint={t('stats.killHint', { n: rows.filter((r) => r.kill).length })} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="ff"
          defaultSort="key"
          pageSize={25}
          csvName="watchman-feature-flags"
          searchPlaceholder={t('search')}
          loading={q.isPending}
          error={q.error}
          onRetry={() => void q.refetch()}
          emptyTitle={t('empty')}
          onRowClick={(r) => router.push(`/admin/flags/${r.id}`)}
          facets={[{ columnId: 'enabled', label: t('cols.enabled'), options: [{ value: 'true', label: t('on') }, { value: 'false', label: t('off') }] }]}
        />
      </Card>
      <ReasonDialog
        open={kill !== null}
        onOpenChange={(o) => !o && setKill(null)}
        title={kill?.enabled ? t('killOffTitle', { key: kill?.key ?? '' }) : t('killOnTitle', { key: kill?.key ?? '' })}
        description={kill?.enabled ? t('killOffBody') : t('killOnBody')}
        confirmLabel={kill?.enabled ? t('turnOff') : t('turnOn')}
        confirmPhrase={kill?.key ?? ''}
        onConfirm={() => kill && save.mutateAsync({ flag: kill, body: { enabled: !kill.enabled } })}
      />
    </div>
  );
}

export const flagSchema = z.object({
  description: z.string().trim().max(300, 'tooLong'),
  rollout: z.coerce.number<string | number>().int('int').min(0, 'rollout').max(100, 'rollout'),
  expires_at: z.string(),
});
export const overrideSchema = z.object({
  tenant_id: z.string().min(1, 'tenant'),
  enabled: z.boolean(),
  rollout: z.coerce.number<string | number>().int('int').min(0, 'rollout').max(100, 'rollout'),
});

export function FlagDetail({ id }: { id: string }) {
  const t = useTranslations('flags');
  const te = useTranslations('flags.errors');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:flags') && online;
  const q = useAllFlags();
  const tenants = useAllTenants();
  const look = useLookups();
  const save = useFlagPatch();
  const flag = q.data?.find((x) => x.id === id);
  const overrides = flag && q.data ? overridesOf(q.data, flag.key) : [];
  type In = z.input<typeof flagSchema>;
  type Out = z.output<typeof flagSchema>;
  const form = useForm<In, unknown, Out>({ resolver: zodResolver(flagSchema), values: { description: flag?.description ?? '', rollout: flag?.rollout_percent ?? 100, expires_at: flag?.expires_at ? flag.expires_at.slice(0, 10) : '' } });
  type OIn = z.input<typeof overrideSchema>;
  type OOut = z.output<typeof overrideSchema>;
  const oform = useForm<OIn, unknown, OOut>({ resolver: zodResolver(overrideSchema), defaultValues: { tenant_id: '', enabled: true, rollout: 100 } });
  const add = useMutation({
    mutationFn: (v: OOut) => post('/feature-flags', { body: { key: flag?.key ?? '', tenant_id: v.tenant_id, enabled: v.enabled, rollout_percent: v.rollout, description: flag?.description ?? undefined } }),
    onSuccess: (row) => {
      qc.setQueryData<FeatureFlag[]>(KEY, (xs) => (xs ? [...xs, row] : xs));
      oform.reset();
      toast.success(t('overrideAdded', { name: look.tenantName(row.tenant_id) }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const remove = useMutation({
    mutationFn: (o: FeatureFlag) => del('/feature-flags/{id}', { params: { id: o.id ?? '' } }),
    onSuccess: (_r, o) => {
      qc.setQueryData<FeatureFlag[]>(KEY, (xs) => xs?.filter((x) => x.id !== o.id));
      toast.success(t('overrideRemoved', { name: look.tenantName(o.tenant_id) }));
    },
  });
  if (q.isPending) return <div className="grid gap-3"><Skeleton className="h-10 w-72" /><Skeleton className="h-48 w-full" /></div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!flag) return <EmptyState title={t('notFound')} action={<Link href="/admin/flags" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>{t('back')}</Link>} />;
  const e = form.formState.errors;
  const oe = oform.formState.errors;
  const used = new Set(overrides.map((o) => o.tenant_id));
  return (
    <div data-testid="flag-detail">
      <Link href="/admin/flags" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft aria-hidden className="size-3.5 rtl:rotate-180" />{t('back')}</Link>
      <PageHeader
        title={<span className="font-mono">{flag.key}</span>}
        description={flag.description ?? undefined}
        meta={<span className="flex gap-1.5">{flag.is_kill_switch ? <Badge tone="danger">{t('killSwitch')}</Badge> : null}<Badge tone={flag.enabled ? 'success' : 'neutral'}>{flag.enabled ? t('on') : t('off')}</Badge></span>}
      />
      <WriteGuard canWrite={can('admin:flags')} className="mb-4" />
      {save.conflict ? <ConflictNotice className="mb-4" onReload={save.clearConflict} /> : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_3fr]">
        <PanelCard title={t('global')} description={t('globalHint')}>
          <form
            noValidate
            className="grid gap-4"
            onSubmit={form.handleSubmit((v) => save.mutate({ flag, body: { description: v.description, rollout_percent: v.rollout, expires_at: v.expires_at ? new Date(`${v.expires_at}T23:59:59+05:30`).toISOString() : null } }))}
          >
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
              <span className="grid">
                <span className="text-sm font-medium">{t('cols.enabled')}</span>
                <span className="text-xs text-muted-foreground">{flag.is_kill_switch ? t('killHint') : t('enabledHint')}</span>
              </span>
              {flag.is_kill_switch ? (
                <ReasonDialog
                  trigger={<Button size="sm" variant={flag.enabled ? 'destructive' : 'secondary'} disabled={!canWrite}>{flag.enabled ? t('turnOff') : t('turnOn')}</Button>}
                  title={flag.enabled ? t('killOffTitle', { key: flag.key ?? '' }) : t('killOnTitle', { key: flag.key ?? '' })}
                  description={flag.enabled ? t('killOffBody') : t('killOnBody')}
                  confirmLabel={flag.enabled ? t('turnOff') : t('turnOn')}
                  confirmPhrase={flag.key ?? ''}
                  onConfirm={() => save.mutateAsync({ flag, body: { enabled: !flag.enabled } })}
                />
              ) : (
                <Switch checked={Boolean(flag.enabled)} disabled={!canWrite} onCheckedChange={(v) => save.mutate({ flag, body: { enabled: v } })} aria-label={t('toggle', { key: flag.key ?? '' })} />
              )}
            </div>
            <Field label={t('cols.rollout')} hint={t('rolloutHint')} error={e.rollout ? te(e.rollout.message === 'int' ? 'int' : 'rollout') : undefined}>
              {(p) => <Input {...p} type="number" inputMode="numeric" min={0} max={100} {...form.register('rollout')} className="w-28" disabled={!canWrite} />}
            </Field>
            <Field label={t('description')} error={e.description ? te('tooLong') : undefined}>
              {(p) => <Textarea {...p} rows={2} {...form.register('description')} disabled={!canWrite} />}
            </Field>
            <Field label={t('cols.expires')} hint={t('expiresHint')}>
              {(p) => <Input {...p} type="date" {...form.register('expires_at')} className="w-44" disabled={!canWrite} />}
            </Field>
            <KeyValues items={[{ label: t('cols.updated'), value: <Time value={flag.updated_at ?? null} /> }, { label: t('created'), value: <Time value={flag.created_at ?? null} mode="date" /> }]} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={!form.formState.isDirty} onClick={() => form.reset()}>{tc('reset')}</Button>
              <Button type="submit" disabled={!canWrite || !form.formState.isDirty} loading={save.isPending}>{tc('save')}</Button>
            </div>
          </form>
        </PanelCard>
        <PanelCard title={t('overrides')} description={t('overridesHint')} bodyClassName="grid gap-4">
          {overrides.length ? (
            <Table label={t('overrides')}>
              <THead><TR><TH>{t('cols.customer')}</TH><TH>{t('cols.enabled')}</TH><TH>{t('cols.rollout')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
              <TBody>
                {overrides.map((o) => (
                  <TR key={o.id}>
                    <TD><Link href={`/admin/tenants/${o.tenant_id}?tab=flags`} className="font-medium hover:underline">{look.tenantName(o.tenant_id)}</Link></TD>
                    <TD><Switch checked={Boolean(o.enabled)} disabled={!canWrite} onCheckedChange={(v) => save.mutate({ flag: o, body: { enabled: v } })} aria-label={t('toggleFor', { key: flag.key ?? '', name: look.tenantName(o.tenant_id) })} /></TD>
                    <TD>
                      <NativeSelect size="sm" aria-label={t('rolloutForTenant', { name: look.tenantName(o.tenant_id) })} value={o.rollout_percent ?? 100} disabled={!canWrite} onChange={(ev) => save.mutate({ flag: o, body: { rollout_percent: Number(ev.target.value) } })} className="w-24">
                        {[...new Set([...ROLLOUT_STEPS, o.rollout_percent ?? 100])].sort((a, b) => a - b).map((p) => <option key={p} value={p}>{p}%</option>)}
                      </NativeSelect>
                    </TD>
                    <TD className="text-end">
                      <ReasonDialog
                        trigger={<IconButton size="sm" variant="ghost" label={t('removeOverride', { name: look.tenantName(o.tenant_id) })} disabled={!canWrite}><Trash2 aria-hidden /></IconButton>}
                        title={t('removeOverride', { name: look.tenantName(o.tenant_id) })}
                        description={t('removeBody', { state: flag.enabled ? t('on') : t('off') })}
                        confirmLabel={t('remove')}
                        onConfirm={() => remove.mutateAsync(o)}
                      />
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState title={t('noOverrides')} description={t('noOverridesHint')} />
          )}
          {canWrite ? (
            <form noValidate className="grid gap-3 rounded-lg border border-dashed border-border p-3 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end" onSubmit={oform.handleSubmit((v) => add.mutate(v))}>
              <LabeledControl label={t('cols.customer')} htmlFor="ov-tenant">
                <NativeSelect id="ov-tenant" {...oform.register('tenant_id')} aria-invalid={oe.tenant_id ? true : undefined} aria-describedby={oe.tenant_id ? 'ov-tenant-e' : undefined}>
                  <option value="">{tc('choose')}</option>
                  {(tenants.data ?? []).filter((x) => !used.has(x.id)).map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
                </NativeSelect>
                {oe.tenant_id ? <span id="ov-tenant-e" role="alert" className="text-xs text-destructive">{te('tenant')}</span> : null}
              </LabeledControl>
              <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-[var(--primary)]" {...oform.register('enabled')} />{t('on')}</label>
              <LabeledControl label={t('cols.rollout')} htmlFor="ov-rollout">
                <Input id="ov-rollout" type="number" min={0} max={100} {...oform.register('rollout')} className="h-9 w-20" aria-invalid={oe.rollout ? true : undefined} />
              </LabeledControl>
              <Button type="submit" loading={add.isPending}><Plus aria-hidden />{t('addOverride')}</Button>
              {oe.rollout ? <span role="alert" className="text-xs text-destructive sm:col-span-4">{te('rollout')}</span> : null}
            </form>
          ) : null}
        </PanelCard>
      </div>
    </div>
  );
}

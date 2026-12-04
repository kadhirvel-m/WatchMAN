'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Archive, Plus, Trash2 } from 'lucide-react';
import { ApiError, del, get, listAll, patch, post } from '@/lib/api/client';
import type { Schemas } from '@/lib/api/types';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Switch } from '@/components/ds/controls';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { LabeledControl, NativeSelect, PanelCard, ReasonDialog, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { useAllTenants, useLookups } from '@/features/admin-shared/queries';

type Policy = Schemas['RetentionPolicies'];
export const DATA_CLASSES = ['events', 'clips', 'alerts', 'chat_messages', 'conversations', 'attendance', 'camera_status_changes', 'ai_usage', 'erp_records', 'vehicles_seen', 'notifications', 'integration_runs', 'reports', 'former_staff', 'audit_logs', 'config_versions'] as const;
/** Legal floors: audit logs ≥ 365 days (CERT-In asks for 180 days of logs; we keep a year). */
export const MIN_DAYS: Partial<Record<(typeof DATA_CLASSES)[number], number>> = { audit_logs: 365 };
const KEY = ['admin', 'retention'] as const;

export const policySchema = z
  .object({
    data_class: z.enum(DATA_CLASSES),
    tenant_id: z.string(),
    days: z.coerce.number<string | number>().int('int').min(1, 'days').max(3650, 'days'),
    action: z.enum(['delete', 'anonymise']),
  })
  .refine((v) => v.days >= (MIN_DAYS[v.data_class] ?? 1), { path: ['days'], message: 'floor' });

export function RetentionView() {
  const t = useTranslations('retentionAdmin');
  const tc = useTranslations('common');
  const f = useFormatter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:retention') && online;
  const tenants = useAllTenants();
  const look = useLookups();
  const q = useQuery({ queryKey: KEY, queryFn: () => listAll((cursor) => get('/retention-policies', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })) });
  const [scope, setScope] = useState('platform');
  const rows = useMemo(() => (q.data ?? []).filter((p) => (scope === 'platform' ? !p.tenant_id : scope === 'all' ? true : p.tenant_id === scope)).sort((a, b) => (a.data_class ?? '').localeCompare(b.data_class ?? '')), [q.data, scope]);
  type In = z.input<typeof policySchema>;
  type Out = z.output<typeof policySchema>;
  const form = useForm<In, unknown, Out>({ resolver: zodResolver(policySchema), defaultValues: { data_class: 'events', tenant_id: '', days: 90, action: 'delete' } });
  const fe = form.formState.errors;
  const create = useMutation({
    mutationFn: (v: Out) => post('/retention-policies', { body: { data_class: v.data_class, tenant_id: v.tenant_id || null, retention_days: v.days, action: v.action, enabled: true } }),
    onSuccess: (p) => {
      qc.setQueryData<Policy[]>(KEY, (xs) => [...(xs ?? []), p]);
      form.reset();
      toast.success(t('created', { cls: t(`classes.${p.data_class}`) }));
    },
    onError: (e) => (e instanceof ApiError && e.status === 409 ? form.setError('data_class', { message: 'duplicate' }) : toast.error(errMsg(e))),
  });
  const update = useMutation({
    mutationFn: ({ p, body }: { p: Policy; body: { retention_days?: number; enabled?: boolean } }) => patch('/retention-policies/{id}', { params: { id: p.id ?? '' }, body }),
    onMutate: async ({ p, body }) => {
      await qc.cancelQueries({ queryKey: KEY });
      const prev = qc.getQueryData<Policy[]>(KEY);
      qc.setQueryData<Policy[]>(KEY, (xs) => xs?.map((x) => (x.id === p.id ? { ...x, ...body } : x)));
      return { prev };
    },
    onError: (e, _v, ctx) => { qc.setQueryData(KEY, ctx?.prev); toast.error(errMsg(e)); },
    onSuccess: () => toast.success(t('saved')),
  });
  const remove = useMutation({
    mutationFn: (p: Policy) => del('/retention-policies/{id}', { params: { id: p.id ?? '' } }),
    onSuccess: (_r, p) => { qc.setQueryData<Policy[]>(KEY, (xs) => xs?.filter((x) => x.id !== p.id)); toast.success(t('removed')); },
  });
  const ferr = fe.data_class ? t('errors.duplicate') : fe.days ? t(`errors.${fe.days.message === 'floor' ? 'floor' : 'days'}`, { min: MIN_DAYS[form.getValues('data_class') as (typeof DATA_CLASSES)[number]] ?? 1 }) : null;
  return (
    <div data-testid="retention">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <WriteGuard canWrite={can('admin:retention')} className="mb-4" />
      <p className="mb-4 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground">{t('legal')}</p>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[2fr_1fr]">
        <PanelCard
          title={t('policies')}
          icon={<Archive />}
          query={q}
          bodyClassName="p-0"
          actions={
            <LabeledControl label={t('scope')} htmlFor="ret-scope" className="[&_label]:sr-only">
              <NativeSelect id="ret-scope" size="sm" value={scope} onChange={(e) => setScope(e.target.value)} className="w-52">
                <option value="platform">{t('platformDefaults')}</option>
                <option value="all">{t('allScopes')}</option>
                {(tenants.data ?? []).map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
              </NativeSelect>
            </LabeledControl>
          }
        >
          {rows.length === 0 ? <EmptyState title={t('empty')} /> : (
            <Table label={t('policies')}>
              <THead><TR><TH>{t('cols.class')}</TH><TH>{t('cols.scope')}</TH><TH>{t('cols.days')}</TH><TH>{t('cols.action')}</TH><TH>{t('cols.enabled')}</TH><TH>{t('cols.updated')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
              <TBody>
                {rows.map((p) => {
                  const cls = p.data_class ?? '';
                  return (
                    <TR key={p.id}>
                      <TD className="font-medium">{t.has(`classes.${cls}`) ? t(`classes.${cls}`) : cls}</TD>
                      <TD className="text-xs">{p.tenant_id ? look.tenantName(p.tenant_id) : <Badge size="sm">{t('platform')}</Badge>}</TD>
                      <TD>
                        <Input
                          type="number"
                          aria-label={t('daysFor', { cls: t.has(`classes.${cls}`) ? t(`classes.${cls}`) : cls })}
                          defaultValue={p.retention_days ?? 0}
                          min={MIN_DAYS[cls as (typeof DATA_CLASSES)[number]] ?? 1}
                          max={3650}
                          disabled={!canWrite}
                          className="h-8 w-24"
                          onBlur={(e) => {
                            const n = Number(e.target.value);
                            const min = MIN_DAYS[cls as (typeof DATA_CLASSES)[number]] ?? 1;
                            if (!Number.isInteger(n) || n < min || n > 3650) { toast.error(t('errors.floor', { min })); e.target.value = String(p.retention_days ?? 0); return; }
                            if (n !== p.retention_days) update.mutate({ p, body: { retention_days: n } });
                          }}
                        />
                      </TD>
                      <TD className="text-xs">{t(`actions.${p.action === 'anonymise' ? 'anonymise' : 'delete'}`)}</TD>
                      <TD><Switch checked={p.enabled !== false} disabled={!canWrite || cls === 'audit_logs'} onCheckedChange={(v) => update.mutate({ p, body: { enabled: v } })} aria-label={t('toggle', { cls: t.has(`classes.${cls}`) ? t(`classes.${cls}`) : cls })} /></TD>
                      <TD><Time value={p.updated_at ?? null} mode="relative" className="whitespace-nowrap text-xs text-muted-foreground" /></TD>
                      <TD className="text-end">
                        {cls !== 'audit_logs' ? (
                          <ReasonDialog
                            trigger={<IconButton size="sm" variant="ghost" disabled={!canWrite} label={t('remove', { cls: t.has(`classes.${cls}`) ? t(`classes.${cls}`) : cls })}><Trash2 aria-hidden /></IconButton>}
                            title={t('remove', { cls: t.has(`classes.${cls}`) ? t(`classes.${cls}`) : cls })}
                            description={t('removeBody')}
                            confirmLabel={t('removeConfirm')}
                            onConfirm={() => remove.mutateAsync(p)}
                          />
                        ) : null}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
          <p className="px-4 py-3 text-xs text-faint">{t('count', { n: f.number(rows.length) })}</p>
        </PanelCard>
        <PanelCard title={t('add')} description={t('addHint')}>
          <form noValidate className="grid gap-3" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
            <LabeledControl label={t('cols.class')} htmlFor="ret-class">
              <NativeSelect id="ret-class" {...form.register('data_class')} disabled={!canWrite}>
                {DATA_CLASSES.map((c) => <option key={c} value={c}>{t(`classes.${c}`)}</option>)}
              </NativeSelect>
            </LabeledControl>
            <LabeledControl label={t('cols.scope')} htmlFor="ret-tenant">
              <NativeSelect id="ret-tenant" {...form.register('tenant_id')} disabled={!canWrite}>
                <option value="">{t('platform')}</option>
                {(tenants.data ?? []).map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
              </NativeSelect>
            </LabeledControl>
            <div className="grid grid-cols-2 gap-3">
              <LabeledControl label={t('cols.days')} htmlFor="ret-days">
                <Input id="ret-days" type="number" {...form.register('days')} disabled={!canWrite} aria-invalid={fe.days ? true : undefined} aria-describedby={ferr ? 'ret-err' : undefined} />
              </LabeledControl>
              <LabeledControl label={t('cols.action')} htmlFor="ret-action">
                <NativeSelect id="ret-action" {...form.register('action')} disabled={!canWrite}>
                  <option value="delete">{t('actions.delete')}</option>
                  <option value="anonymise">{t('actions.anonymise')}</option>
                </NativeSelect>
              </LabeledControl>
            </div>
            {ferr ? <p id="ret-err" role="alert" className="text-xs text-destructive">{ferr}</p> : null}
            <Button type="submit" loading={create.isPending} disabled={!canWrite}><Plus aria-hidden />{t('addButton')}</Button>
          </form>
        </PanelCard>
      </div>
    </div>
  );
}

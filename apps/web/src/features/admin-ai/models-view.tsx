'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ArrowLeft, Boxes, FlaskConical, Rocket, Undo2 } from 'lucide-react';
import { get, post } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, Skeleton } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { KeyValues, PanelCard, ReasonDialog, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { useAllTenants } from '@/features/admin-shared/queries';

export type Model = ResponseOf<'/admin/models', 'get'>['items'][number];
type Stage = Model['stage'];
export const STAGES: Stage[] = ['shadow', 'canary', 'ga', 'retired'];
export const STAGE_TONE: Record<Stage, 'neutral' | 'warning' | 'success' | 'outline'> = { shadow: 'neutral', canary: 'warning', ga: 'success', retired: 'outline' };

export const useModels = () => useQuery({ queryKey: ['admin', 'models'], queryFn: async () => (await get('/admin/models')).items, refetchInterval: 30_000 });

export const canarySchema = z.object({ percent: z.coerce.number<string | number>().int('int').min(1, 'range').max(99, 'range') });

/** Current GA model for the same task (the baseline a candidate is compared with). */
export const baselineOf = (models: readonly Model[], m: Model) => models.find((x) => x.task === m.task && x.stage === 'ga' && x.id !== m.id);

function StageBadge({ stage }: { stage: Stage }) {
  const t = useTranslations('models');
  return <Badge size="sm" tone={STAGE_TONE[stage]}>{t(`stage.${stage}`)}</Badge>;
}

function pct(v: number | null | undefined, f: ReturnType<typeof useFormatter>) {
  return v === null || v === undefined ? '—' : f.number(v, { style: 'percent', maximumFractionDigits: 1 });
}

export function ModelsView() {
  const t = useTranslations('models');
  const f = useFormatter();
  const router = useRouter();
  const q = useModels();
  const rows = q.data ?? [];
  const h = useMemo(() => gridColumnHelper<Model>(), []);
  const columns = useMemo(
    () => [
      h.accessor('name', { id: 'name', cell: (c) => <span className="grid"><Link href={`/admin/models/${c.row.original.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link><span className="font-mono text-xs text-faint">{c.row.original.version}</span></span> }),
      h.accessor('task', { id: 'task', filterFn: 'inSet', cell: (c) => <span className="font-mono text-xs">{c.getValue()}</span> }),
      h.accessor('stage', { id: 'stage', filterFn: 'inSet', cell: (c) => <StageBadge stage={c.getValue()} /> }),
      h.accessor('canary_percent', { id: 'canary', cell: (c) => <span className="tabular">{c.row.original.stage === 'canary' ? `${c.getValue()}%` : c.row.original.stage === 'ga' ? '100%' : '—'}</span> }),
      h.accessor((r) => r.metrics.precision ?? null, { id: 'precision', cell: (c) => <span className="tabular">{pct(c.getValue(), f)}</span> }),
      h.accessor((r) => r.metrics.recall ?? null, { id: 'recall', cell: (c) => <span className="tabular">{pct(c.getValue(), f)}</span> }),
      h.accessor((r) => r.metrics.false_alarm_rate ?? null, { id: 'far', cell: (c) => <span className="tabular">{pct(c.getValue(), f)}</span> }),
      h.accessor((r) => r.promoted_at ?? r.created_at, { id: 'promoted', sortFn: 'datetime', cell: (c) => <Time value={c.getValue() ?? null} mode="relative" className="whitespace-nowrap text-xs text-muted-foreground" /> }),
    ],
    [h, f],
  );
  const info: Record<string, GridColumnInfo<Model>> = {
    name: { label: t('cols.name'), pinned: true },
    task: { label: t('cols.task') },
    stage: { label: t('cols.stage') },
    canary: { label: t('cols.traffic'), align: 'end' },
    precision: { label: t('cols.precision'), align: 'end' },
    recall: { label: t('cols.recall'), align: 'end' },
    far: { label: t('cols.far'), align: 'end' },
    promoted: { label: t('cols.promoted') },
  };
  const tasks = [...new Set(rows.map((m) => m.task))];
  return (
    <div data-testid="models">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3">
        <Stat label={t('stats.ga')} icon={<Rocket />} loading={q.isPending} value={f.number(rows.filter((m) => m.stage === 'ga').length)} hint={t('stats.gaHint', { n: tasks.length })} />
        <Stat label={t('stats.canary')} icon={<FlaskConical />} loading={q.isPending} value={f.number(rows.filter((m) => m.stage === 'canary').length)} hint={t('stats.canaryHint')} />
        <Stat label={t('stats.shadow')} icon={<Boxes />} loading={q.isPending} value={f.number(rows.filter((m) => m.stage === 'shadow').length)} hint={t('stats.shadowHint')} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="mdl"
          defaultSort="task"
          pageSize={25}
          csvName="watchman-models"
          searchPlaceholder={t('search')}
          loading={q.isPending}
          error={q.error}
          onRetry={() => void q.refetch()}
          emptyTitle={t('empty')}
          onRowClick={(r) => router.push(`/admin/models/${r.id}`)}
          facets={[
            { columnId: 'stage', label: t('cols.stage'), options: STAGES.map((s) => ({ value: s, label: t(`stage.${s}`) })) },
            { columnId: 'task', label: t('cols.task'), options: tasks.map((x) => ({ value: x, label: x })) },
          ]}
        />
      </Card>
      <p className="mt-3 text-xs text-muted-foreground">{t('legend')}</p>
    </div>
  );
}

function MetricDelta({ label, value, base, lowerIsBetter }: { label: string; value: number | null | undefined; base: number | null | undefined; lowerIsBetter?: boolean }) {
  const f = useFormatter();
  const t = useTranslations('models');
  const d = value != null && base != null ? value - base : null;
  const good = d === null ? null : lowerIsBetter ? d < 0 : d > 0;
  return (
    <div className="grid gap-0.5 rounded-lg border border-border bg-surface-2 p-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="tabular text-lg font-semibold">{pct(value, f)}</span>
      <span className={cn('tabular text-xs', d === null || Math.abs(d) < 0.0005 ? 'text-faint' : good ? 'text-success' : 'text-destructive')}>
        {d === null ? t('noBaseline') : t('vsBaseline', { d: `${d > 0 ? '+' : ''}${(d * 100).toFixed(1)} pp` })}
      </span>
    </div>
  );
}

export function ModelCanary({ id }: { id: string }) {
  const t = useTranslations('models');
  const tv = useTranslations('models.errors');
  const qc = useQueryClient();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:ai') && online;
  const q = useModels();
  const tenants = useAllTenants();
  const m = q.data?.find((x) => x.id === id);
  const base = m && q.data ? baselineOf(q.data, m) : undefined;
  const [pinned, setPinned] = useState<string[] | null>(null);
  const pins = pinned ?? m?.tenant_ids ?? [];
  type In = z.input<typeof canarySchema>;
  type Out = z.output<typeof canarySchema>;
  const form = useForm<In, unknown, Out>({ resolver: zodResolver(canarySchema), values: { percent: m?.stage === 'canary' ? m.canary_percent : 10 } });
  const percent = useWatch({ control: form.control, name: 'percent' });
  const rollout = useMutation({
    mutationFn: (b: { stage: 'shadow' | 'canary' | 'ga' | 'rollback'; reason: string; canary_percent?: number; tenant_ids?: string[] }) => post('/admin/models/{id}/rollout', { params: { id }, body: b }),
    onSuccess: (r) => {
      qc.setQueryData<Model[]>(['admin', 'models'], (prev) => prev?.map((x) => (x.id === r.id ? r : x)));
      void qc.invalidateQueries({ queryKey: ['admin', 'models'] });
      toast.success(t('done', { stage: t(`stage.${r.stage}`) }));
      setPinned(null);
    },
  });
  if (q.isPending) return <div className="grid gap-3"><Skeleton className="h-10 w-72" /><Skeleton className="h-40 w-full" /></div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!m) return <EmptyState title={t('notFound')} action={<Link href="/admin/models" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>{t('back')}</Link>} />;
  const live = m.stage === 'canary' || m.stage === 'ga';
  const pe = form.formState.errors.percent;
  return (
    <div data-testid="model-canary">
      <Link href="/admin/models" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft aria-hidden className="size-3.5 rtl:rotate-180" />{t('back')}</Link>
      <PageHeader title={m.name} description={t('detailSubtitle', { task: m.task, version: m.version })} meta={<StageBadge stage={m.stage} />} />
      <WriteGuard canWrite={can('admin:ai')} className="mb-4" />
      <ol aria-label={t('pipeline')} className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {STAGES.map((s, i) => {
          const cur = STAGES.indexOf(m.stage);
          const state = s === m.stage ? 'current' : m.stage !== 'retired' && i < cur ? 'done' : 'todo';
          return (
            <li key={s} aria-current={state === 'current' ? 'step' : undefined} className={cn('rounded-lg border p-3 text-sm', state === 'current' ? 'border-brand-line bg-accent text-primary' : state === 'done' ? 'border-success/30 bg-success-bg text-success' : 'border-border text-muted-foreground')}>
              <span className="block text-2xs uppercase tracking-wide">{t('step', { n: i + 1 })}</span>
              <span className="font-medium">{t(`stage.${s}`)}</span>
              <span className="block text-xs opacity-80">{t(`stageHint.${s}`)}</span>
            </li>
          );
        })}
      </ol>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[3fr_2fr]">
        <PanelCard title={t('metrics')} description={base ? t('baseline', { name: base.name, version: base.version }) : t('noBaselineLong')}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <MetricDelta label={t('cols.precision')} value={m.metrics.precision} base={base?.metrics.precision} />
            <MetricDelta label={t('cols.recall')} value={m.metrics.recall} base={base?.metrics.recall} />
            <MetricDelta label={t('cols.far')} value={m.metrics.false_alarm_rate} base={base?.metrics.false_alarm_rate} lowerIsBetter />
          </div>
          <KeyValues
            className="mt-4"
            items={[
              { label: t('evalSet'), value: m.metrics.eval_set ?? '—', mono: true },
              { label: t('cols.traffic'), value: m.stage === 'canary' ? `${m.canary_percent}%` : m.stage === 'ga' ? '100%' : '0%' },
              { label: t('created'), value: <Time value={m.created_at} /> },
              { label: t('cols.promoted'), value: m.promoted_at ? <Time value={m.promoted_at} /> : '—' },
              { label: t('pinnedCustomers'), value: m.tenant_ids.length ? m.tenant_ids.map((x) => tenants.data?.find((tn) => tn.id === x)?.name ?? x.slice(0, 8)).join(', ') : t('allCustomers') },
            ]}
          />
        </PanelCard>
        <PanelCard title={t('rollout')} description={t('rolloutHint')}>
          <div className="grid gap-4">
            <form noValidate className="grid gap-3" onSubmit={(e) => e.preventDefault()}>
              <Field label={t('percent')} error={pe ? tv(pe.message === 'int' ? 'int' : 'range') : undefined} hint={t('percentHint')}>
                {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={99} {...form.register('percent')} className="w-28" disabled={!canWrite || m.stage === 'retired'} />}
              </Field>
              <fieldset className="grid gap-1.5">
                <legend className="mb-1 text-sm font-medium">{t('pinTo')}</legend>
                <div className="grid max-h-40 gap-1 overflow-y-auto rounded-md border border-border p-2">
                  {(tenants.data ?? []).map((tn) => (
                    <label key={tn.id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" className="size-4 accent-[var(--primary)]" disabled={!canWrite} checked={pins.includes(tn.id ?? '')} onChange={(e) => setPinned(e.target.checked ? [...pins, tn.id ?? ''] : pins.filter((x) => x !== tn.id))} />
                      <span className="truncate">{tn.name}</span>
                    </label>
                  ))}
                </div>
                <span className="text-xs text-faint">{t('pinHint')}</span>
              </fieldset>
              <ReasonDialog
                trigger={<Button type="button" variant="secondary" disabled={!canWrite || m.stage === 'retired'} data-testid="model-canary-start"><FlaskConical aria-hidden />{m.stage === 'canary' ? t('updateCanary') : t('startCanary')}</Button>}
                title={t('canaryTitle', { name: m.name, pct: Number(percent) || 0 })}
                description={t('canaryBody')}
                confirmLabel={t('startCanary')}
                tone="default"
                onConfirm={async ({ reason }) => {
                  const ok = await form.trigger();
                  if (!ok) throw new Error(tv('range'));
                  await rollout.mutateAsync({ stage: 'canary', canary_percent: Number(form.getValues('percent')), tenant_ids: pins, reason });
                }}
              />
            </form>
            <div className="grid gap-2 border-t border-border pt-4 sm:grid-cols-2">
              <ReasonDialog
                trigger={<Button disabled={!canWrite || m.stage !== 'canary'} data-testid="model-promote"><Rocket aria-hidden />{t('promote')}</Button>}
                title={t('promoteTitle', { name: m.name })}
                description={base ? t('promoteBody', { old: `${base.name} ${base.version}` }) : t('promoteBodyNoBase')}
                confirmLabel={t('promote')}
                confirmPhrase="PROMOTE"
                onConfirm={({ reason }) => rollout.mutateAsync({ stage: 'ga', reason })}
              />
              <ReasonDialog
                trigger={<Button variant="destructive" disabled={!canWrite || !live} data-testid="model-rollback"><Undo2 aria-hidden />{t('rollback')}</Button>}
                title={t('rollbackTitle', { name: m.name })}
                description={base ? t('rollbackBody', { old: `${base.name} ${base.version}` }) : t('rollbackBodyNoBase')}
                confirmLabel={t('rollback')}
                confirmPhrase="ROLLBACK"
                onConfirm={({ reason }) => rollout.mutateAsync({ stage: 'rollback', reason })}
              />
              {m.stage === 'canary' ? (
                <ReasonDialog
                  trigger={<Button variant="ghost" className="sm:col-span-2" disabled={!canWrite}>{t('backToShadow')}</Button>}
                  title={t('backToShadow')}
                  description={t('shadowBody')}
                  confirmLabel={t('backToShadow')}
                  tone="default"
                  onConfirm={({ reason }) => rollout.mutateAsync({ stage: 'shadow', reason })}
                />
              ) : null}
            </div>
          </div>
        </PanelCard>
      </div>
    </div>
  );
}

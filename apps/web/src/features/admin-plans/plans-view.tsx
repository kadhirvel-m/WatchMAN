'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, EyeOff, Package, Plus, Tag } from 'lucide-react';
import { ApiError, patch } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import type { Plan } from '@/lib/api/types';
import { formatPaise } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { useCrumb } from '@/components/shell/shell-context';
import { KeyValues, ReasonDialog } from '@/features/admin-shared/components';
import { useAllPlans, useAllSubscriptions, useLookups } from '@/features/admin-shared/queries';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { PLAN_KINDS, PLAN_VERTICALS, PlanForm } from './plan-form';


interface Row {
  id: string;
  plan: Plan;
  name: string;
  code: string;
  vertical: string;
  kind: string;
  price: number;
  unit: string;
  retention: number;
  subscribers: number;
  active: string;
}

const useSubscriberCounts = () => {
  const subs = useAllSubscriptions();
  return useMemo(() => {
    const m = new Map<string, number>();
    for (const s of subs.data ?? []) if (s.status !== 'cancelled' && s.status !== 'expired') m.set(s.plan_id ?? '', (m.get(s.plan_id ?? '') ?? 0) + 1);
    return m;
  }, [subs.data]);
};

export function PlansView() {
  const t = useTranslations('plansAdmin');
  const tf = useTranslations('plansAdmin.form');
  const tc = useTranslations('common');
  const f = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const plans = useAllPlans();
  const counts = useSubscriberCounts();
  const rows = useMemo<Row[]>(
    () =>
      (plans.data ?? []).map((p) => ({
        id: p.id ?? '',
        plan: p,
        name: pickLocale(p.name, locale),
        code: p.code ?? '',
        vertical: p.vertical ?? 'any',
        kind: p.kind ?? 'base',
        price: p.price_paise ?? 0,
        unit: p.unit ?? '',
        retention: p.retention_days ?? 0,
        subscribers: counts.get(p.id ?? '') ?? 0,
        active: p.active === false ? 'hidden' : 'active',
      })),
    [plans.data, counts, locale],
  );
  const deactivate = useMutation({
    mutationFn: async (sel: Row[]) => Promise.all(sel.map((r) => patch('/plans/{id}', { params: { id: r.id }, body: { active: false }, headers: { 'If-Match': r.plan.updated_at ?? '' } }))),
    onSuccess: (_x, sel) => {
      void qc.invalidateQueries({ queryKey: ['plans'] });
      toast.success(t('hidden', { n: sel.length }));
    },
    onError: (e) => toast.error(e instanceof ApiError && e.isConflict ? t('conflict') : errMsg(e)),
  });
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('name', {
        id: 'name',
        cell: (c) => (
          <span className="grid min-w-40">
            <Link href={`/admin/plans/${c.row.original.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
              {c.getValue()}
            </Link>
            <span className="font-mono text-xs text-faint">{c.row.original.code}</span>
          </span>
        ),
      }),
      h.accessor('vertical', { id: 'vertical', filterFn: 'inSet', cell: (c) => tf(`verticals.${c.getValue() as 'any'}`) }),
      h.accessor('kind', { id: 'kind', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone="outline">{tf.has(`kinds.${c.getValue()}`) ? tf(`kinds.${c.getValue()}`) : c.getValue()}</Badge> }),
      h.accessor('price', {
        id: 'price',
        cell: (c) => (
          <span className="tabular whitespace-nowrap">
            {formatPaise(c.getValue(), locale)}
            <span className="text-xs text-faint"> / {tf.has(`units.${c.row.original.unit}`) ? tf(`units.${c.row.original.unit}`) : c.row.original.unit}</span>
          </span>
        ),
      }),
      h.accessor('retention', { id: 'retention', cell: (c) => (c.getValue() ? tf('days', { n: c.getValue() }) : '—') }),
      h.accessor('subscribers', { id: 'subscribers', cell: (c) => <span className="tabular">{f.number(c.getValue())}</span> }),
      h.accessor('active', { id: 'active', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={c.getValue() === 'active' ? 'success' : 'neutral'}>{t(`visibility.${c.getValue() as 'active'}`)}</Badge> }),
    ],
    [h, f, locale, t, tf],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    name: { label: t('cols.name'), pinned: true },
    vertical: { label: t('cols.vertical') },
    kind: { label: t('cols.kind') },
    price: { label: t('cols.price'), align: 'end', csv: (r) => (r.price / 100).toFixed(2) },
    retention: { label: t('cols.retention'), align: 'end' },
    subscribers: { label: t('cols.subscribers'), align: 'end' },
    active: { label: tc('status') },
  };
  const base = rows.filter((r) => r.kind === 'base' && r.active === 'active');
  return (
    <div data-testid="plans">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          can('admin:plans') ? (
            <Link href="/admin/plans/new" className={buttonVariants({ size: 'sm' })}>
              <Plus aria-hidden />
              {t('new')}
            </Link>
          ) : null
        }
      />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3">
        <Stat label={t('stats.live')} icon={<Tag />} loading={plans.isPending} value={f.number(base.length)} hint={t('stats.liveHint')} />
        <Stat label={t('stats.addons')} icon={<Package />} loading={plans.isPending} value={f.number(rows.filter((r) => r.kind !== 'base').length)} hint={t('stats.addonsHint')} />
        <Stat label={t('stats.hidden')} icon={<EyeOff />} loading={plans.isPending} value={f.number(rows.filter((r) => r.active === 'hidden').length)} hint={t('stats.hiddenHint')} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="pl"
          defaultSort="name"
          pageSize={25}
          csvName="watchman-plans"
          loading={plans.isPending}
          error={plans.error}
          onRetry={() => void plans.refetch()}
          emptyTitle={t('empty')}
          onRowClick={(r) => router.push(`/admin/plans/${r.id}`)}
          facets={[
            { columnId: 'vertical', label: t('cols.vertical'), options: PLAN_VERTICALS.map((v) => ({ value: v, label: tf(`verticals.${v}`) })) },
            { columnId: 'kind', label: t('cols.kind'), options: PLAN_KINDS.map((v) => ({ value: v, label: tf(`kinds.${v}`) })) },
            { columnId: 'active', label: tc('status'), options: (['active', 'hidden'] as const).map((v) => ({ value: v, label: t(`visibility.${v}`) })) },
          ]}
          bulkActions={
            can('admin:plans')
              ? (sel, clear) => (
                  <ReasonDialog
                    title={t('hideTitle', { n: sel.length })}
                    description={t('hideBody')}
                    confirmLabel={t('hide')}
                    requireReason={false}
                    tone="default"
                    trigger={
                      <Button size="xs" variant="secondary" disabled={sel.every((r) => r.active === 'hidden')}>
                        <EyeOff aria-hidden />
                        {t('hide')}
                      </Button>
                    }
                    onConfirm={async () => {
                      await deactivate.mutateAsync(sel.filter((r) => r.active === 'active'));
                      clear();
                    }}
                  />
                )
              : undefined
          }
        />
      </Card>
    </div>
  );
}

export function PlanNew() {
  const t = useTranslations('plansAdmin');
  const tk = useTranslations('adminKit');
  return (
    <div data-testid="plan-new">
      <PageHeader
        title={t('newTitle')}
        description={t('newSubtitle')}
        actions={
          <Link href="/admin/plans" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            <ArrowLeft aria-hidden className="rtl:rotate-180" />
            {tk('back')}
          </Link>
        }
      />
      <Card className="max-w-3xl">
        <CardContent className="pt-4">
          <PlanForm />
        </CardContent>
      </Card>
    </div>
  );
}

export function PlanDetail({ id }: { id: string }) {
  const t = useTranslations('plansAdmin');
  const tf = useTranslations('plansAdmin.form');
  const locale = useLocale();
  const { can } = useMe();
  const [editing, setEditing] = useState(false);
  const plans = useAllPlans();
  const subs = useAllSubscriptions();
  const look = useLookups();
  const p = plans.data?.find((x) => x.id === id);
  useCrumb(p ? pickLocale(p.name, locale) : null);
  const subscribers = (subs.data ?? []).filter((s) => s.plan_id === id && s.status !== 'cancelled' && s.status !== 'expired');
  if (plans.isPending)
    return (
      <LoadingRegion className="grid gap-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-64 w-full" />
      </LoadingRegion>
    );
  if (!plans.data) return <ErrorState error={plans.error} onRetry={() => void plans.refetch()} />;
  if (!p) return <EmptyState title={t('notFound')} />;
  return (
    <div data-testid="plan-detail">
      <Link href="/admin/plans" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
        {t('back')}
      </Link>
      <PageHeader
        title={pickLocale(p.name, locale)}
        description={p.description ?? undefined}
        meta={
          <span className="flex items-center gap-2">
            <Badge tone={p.active === false ? 'neutral' : 'success'}>{t(`visibility.${p.active === false ? 'hidden' : 'active'}`)}</Badge>
            <span className="font-mono text-xs text-faint">{p.code}</span>
          </span>
        }
        actions={
          can('admin:plans') && !editing ? (
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              {t('edit')}
            </Button>
          ) : null
        }
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_22rem]">
        <Card>
          <CardHeader title={editing ? t('editTitle') : t('details')} />
          <CardContent>
            {editing ? (
              <PlanForm plan={p} subscribers={subscribers.length} onDone={() => setEditing(false)} />
            ) : (
              <KeyValues
                items={[
                  { label: tf('price'), value: `${formatPaise(p.price_paise ?? 0, locale)} / ${tf.has(`units.${p.unit}`) ? tf(`units.${p.unit}`) : p.unit}` },
                  { label: tf('period'), value: tf.has(`periods.${p.billing_period}`) ? tf(`periods.${p.billing_period}`) : (p.billing_period ?? '—') },
                  { label: tf('vertical'), value: tf.has(`verticals.${p.vertical}`) ? tf(`verticals.${p.vertical}`) : (p.vertical ?? '—') },
                  { label: tf('kind'), value: tf.has(`kinds.${p.kind}`) ? tf(`kinds.${p.kind}`) : (p.kind ?? '—') },
                  { label: tf('retention'), value: p.retention_days ? tf('days', { n: p.retention_days }) : '—' },
                  { label: tf('maxCameras'), value: p.max_cameras ?? '—' },
                  { label: tf('minTerm'), value: p.min_term_months ?? '—' },
                  { label: t('gst'), value: `${(p.gst_rate_bps ?? 1800) / 100}% · SAC ${p.sac_code ?? '998319'}` },
                  { label: tf('nameTa'), value: pickLocale(p.name, 'ta') || '—' },
                  { label: t('updated'), value: <Time value={p.updated_at ?? null} /> },
                ]}
              />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader title={t('subscribers', { n: subscribers.length })} />
          {subscribers.length === 0 ? (
            <CardContent>
              <p className="text-xs text-faint">{t('noSubscribers')}</p>
            </CardContent>
          ) : (
            <Table label={t('subscribers', { n: subscribers.length })}>
              <THead>
                <TR>
                  <TH>{t('cols.customer')}</TH>
                  <TH className="text-end">{t('cols.qty')}</TH>
                </TR>
              </THead>
              <TBody>
                {subscribers.map((s) => (
                  <TR key={s.id}>
                    <TD>
                      <Link href={`/admin/tenants/${s.tenant_id}`} className="hover:underline">
                        {look.tenantName(s.tenant_id)}
                      </Link>
                    </TD>
                    <TD className="tabular text-end">{s.quantity}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      </div>
    </div>
  );
}

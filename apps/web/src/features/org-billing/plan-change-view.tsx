'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { ArrowDownRight, ArrowUpRight, Check, Info } from 'lucide-react';
import { post } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import { useCameras } from '@/lib/api/hooks';
import { cn } from '@/lib/utils';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Radio, RadioGroup } from '@/components/ds/controls';
import { ConfirmDialog } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { SegmentedControl } from '@/components/ds/tabs';
import { Skeleton, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { usePlans, useSubscriptions } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, DetailList, GatedButton, PageSkeleton, useMoney } from '@/features/org-shared/ui';
import { BillingNav } from './shared';

type Effective = 'now' | 'next_cycle';

export function PlanChangeView() {
  const t = useTranslations('planChange');
  const nowMs = useNow().getTime();
  const locale = useLocale();
  const money = useMoney();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const subs = useSubscriptions();
  const plans = usePlans();
  const cameras = useCameras();
  const gate = useWriteGate('billing:retention');
  const [planId, setPlanId] = useState<string | undefined>(undefined);
  const [effective, setEffective] = useState<Effective>('next_cycle');
  const [confirming, setConfirming] = useState(false);
  const sub = subs.data?.[0];
  const current = (plans.data ?? []).find((p) => p.id === sub?.plan_id);
  const target = (plans.data ?? []).find((p) => p.id === planId);
  const preview = useQuery({
    queryKey: ['plan-change', sub?.id, planId, effective],
    queryFn: () => post('/subscriptions/{id}/plan-change', { params: { id: sub?.id ?? '' }, body: { plan_id: planId ?? '', effective, dry_run: true } }),
    enabled: Boolean(sub?.id && planId && planId !== sub?.plan_id),
    retry: false,
  });
  const apply = useMutation({
    mutationFn: () => post('/subscriptions/{id}/plan-change', { params: { id: sub?.id ?? '' }, body: { plan_id: planId ?? '', effective } }),
    onSuccess: (r) => {
      toast.success(r.status === 'requested' ? t('requested') : t('applied'));
      void qc.invalidateQueries({ queryKey: ['subscriptions'] });
      router.push('/billing');
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (!subs.data || !plans.data) {
    const err = subs.error ?? plans.error;
    return err ? <ApiErrorState error={err} onRetry={() => void (subs.refetch(), plans.refetch())} /> : <PageSkeleton cards={3} />;
  }
  const cams = (cameras.data ?? []).length;
  const options = plans.data.filter((p) => p.active !== false && p.kind !== 'addon').sort((a, b) => (a.price_paise ?? 0) - (b.price_paise ?? 0));
  const downgrade = Boolean(target && current && (target.price_paise ?? 0) < (current.price_paise ?? 0));
  const inMinTerm = Boolean(sub?.min_term_end && new Date(sub.min_term_end).getTime() > nowMs);
  const p = preview.data;

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner context="billing" />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <BillingNav />
      <RadioGroup aria-label={t('choose')} value={planId ?? sub?.plan_id ?? ''} onValueChange={setPlanId} className="grid gap-3 md:grid-cols-3 [&>*]:min-w-0">
        {options.map((pl) => {
          const isCurrent = pl.id === sub?.plan_id;
          const tooSmall = (pl.max_cameras ?? Infinity) < cams;
          const features = Object.keys((pl.features ?? {}) as Record<string, unknown>);
          return (
            <label key={pl.id} className={cn('relative flex cursor-pointer flex-col gap-3 rounded-xl border border-border bg-surface p-4 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring', (planId ?? sub?.plan_id) === pl.id && 'border-primary bg-accent')} data-testid={`plan-${pl.code}`}>
              <span className="flex items-center gap-2">
                <Radio value={pl.id ?? ''} />
                <span className="text-[15px] font-semibold">{pickLocale(pl.name, locale)}</span>
                {isCurrent ? <Badge size="sm" tone="brand">{t('current')}</Badge> : null}
              </span>
              <span>
                <span className="text-2xl font-semibold tabular">{money(pl.price_paise, { compact: true })}</span>
                <span className="text-xs text-muted-foreground"> {t('perCamera')}</span>
              </span>
              <span className="text-xs text-muted-foreground">{pl.description}</span>
              <ul className="grid gap-1 text-xs">
                <li>{t('upTo', { count: pl.max_cameras ?? 0 })}</li>
                <li>{t('retention', { days: pl.retention_days ?? 0 })}</li>
                {features.slice(0, 5).map((f) => (
                  <li key={f} className="flex items-center gap-1.5 text-muted-foreground"><Check className="size-3 text-success" aria-hidden />{t.has(`feature.${f}`) ? t(`feature.${f}` as 'feature.alerts') : f}</li>
                ))}
              </ul>
              {tooSmall && !isCurrent ? <Badge size="sm" tone="warning" className="self-start">{t('tooSmall', { count: cams })}</Badge> : null}
            </label>
          );
        })}
      </RadioGroup>

      <div className="grid gap-5 lg:grid-cols-[1fr_22rem] [&>*]:min-w-0">
        <Card>
          <CardHeader title={t('previewTitle')} description={t('previewHint')} />
          <CardContent className="grid gap-4">
            <SegmentedControl label={t('when')} value={effective} onValueChange={setEffective} options={[{ value: 'next_cycle', label: t('nextCycle') }, { value: 'now', label: t('now') }]} />
            {!planId || planId === sub?.plan_id ? (
              <p className="text-xs text-faint">{t('pick')}</p>
            ) : preview.isPending ? (
              <div className="grid gap-2"><Skeleton className="h-5 w-full" /><Skeleton className="h-5 w-2/3" /></div>
            ) : preview.error ? (
              <ApiErrorState error={preview.error} onRetry={() => void preview.refetch()} compact />
            ) : p ? (
              <>
                <DetailList
                  items={[
                    { label: t('change'), value: <span className="inline-flex items-center gap-1">{downgrade ? <ArrowDownRight className="size-3.5 text-warning" aria-hidden /> : <ArrowUpRight className="size-3.5 text-success" aria-hidden />}{pickLocale(current?.name, locale)} → {pickLocale(target?.name, locale)}</span> },
                    { label: t('effectiveAt'), value: <Time value={p.effective_at} mode="date" /> },
                    { label: t('proration'), value: <span className="tabular">{money(p.proration_paise)}</span> },
                    { label: t('newMonthly'), value: <span className="tabular">{money(p.new_monthly_paise)}</span> },
                    { label: t('gst'), value: <span className="tabular">{money(p.gst_paise)}</span> },
                    { label: t('total'), value: <span className="tabular font-semibold">{money(p.new_monthly_paise + p.gst_paise)}</span> },
                  ]}
                />
                {p.requires_approval ? <p role="note" className="flex gap-2 rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning"><Info className="size-4 shrink-0" aria-hidden />{t('approval')}</p> : null}
                {downgrade && inMinTerm ? <p role="note" className="rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">{t('minTerm')} <Time value={sub?.min_term_end} mode="date" /></p> : null}
              </>
            ) : null}
          </CardContent>
        </Card>
        <aside className="grid content-start gap-3">
          <p className="text-xs text-muted-foreground">{t('note')}</p>
          <GatedButton gate={gate} disabled={!p} onClick={() => setConfirming(true)} data-testid="confirm-plan">
            {p?.requires_approval ? t('request') : t('confirm')}
          </GatedButton>
          <Button variant="ghost" onClick={() => router.push('/billing')}>{t('cancel')}</Button>
        </aside>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={downgrade ? t('downTitle') : t('upTitle')}
        description={downgrade ? t('downBody') : t('upBody', { amount: money((p?.proration_paise ?? 0)) })}
        confirmLabel={p?.requires_approval ? t('request') : t('confirm')}
        confirmText={downgrade ? pickLocale(target?.name, 'en').toLowerCase() || undefined : undefined}
        tone={downgrade ? 'danger' : 'default'}
        onConfirm={() => apply.mutateAsync()}
      />
    </div>
  );
}

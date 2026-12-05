'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { AlarmClock, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { get, listAll, patch } from '@/lib/api/client';
import { asRecord, asString } from '@/lib/api/json';
import type { Tenant } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { IconButton, buttonVariants } from '@/components/ds/button';
import { PageHeader } from '@/components/ds/page';
import { ErrorState, Skeleton, LoadingRegion } from '@/components/ds/states';
import { useMe } from '@/components/common/me-context';
import { Countdown, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { tenantCity, useAllCameras, useAllTenants, useLookups, useAllSubscriptions } from '@/features/admin-shared/queries';

export const STAGES = ['signed', 'survey', 'install', 'shadow', 'live'] as const;
export type Stage = (typeof STAGES)[number];
const DAY = 86_400_000;
export const STALL_DAYS = 7;

/** Stage stored in tenant.settings.onboarding_stage; otherwise derived from surveys, cameras and status. */
export function stageOf(t: Tenant, cams: number, survey: 'none' | 'open' | 'done'): Stage {
  const stored = asString(asRecord(t.settings).onboarding_stage);
  if ((STAGES as readonly string[]).includes(stored)) return stored as Stage;
  if (t.status === 'shadow') return cams === 0 ? (survey === 'done' ? 'install' : survey === 'open' ? 'survey' : 'signed') : 'shadow';
  return 'live';
}

export function isStalled(t: Tenant, stage: Stage, now: number): boolean {
  if (stage === 'live') return false;
  const since = Date.parse(asString(asRecord(t.settings).onboarding_stage_at) || t.updated_at || t.created_at || '');
  return !Number.isNaN(since) && now - since > STALL_DAYS * DAY;
}

export function OnboardingView() {
  const t = useTranslations('onboardingPipeline');
  const tk = useTranslations('adminKit');
  const qc = useQueryClient();
  const online = useOnline();
  const { can } = useMe();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const tenants = useAllTenants();
  const cams = useAllCameras();
  const subs = useAllSubscriptions();
  const look = useLookups();
  const surveys = useQuery({ queryKey: ['site-surveys', 'platform'], queryFn: () => listAll((cursor) => get('/site-surveys', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })) });
  const [announce, setAnnounce] = useState('');
  const canWrite = can('admin:tenants');

  const cards = useMemo(() => {
    const camCount = new Map<string, number>();
    for (const c of cams.data ?? []) camCount.set(c.tenant_id ?? '', (camCount.get(c.tenant_id ?? '') ?? 0) + 1);
    const surveyState = new Map<string, 'open' | 'done'>();
    for (const s of surveys.data ?? []) {
      const k = s.tenant_id ?? '';
      if (s.completed_at || s.status === 'completed') surveyState.set(k, 'done');
      else if (!surveyState.has(k)) surveyState.set(k, 'open');
    }
    return (tenants.data ?? [])
      .filter((x) => x.status !== 'cancelled' && (x.status === 'shadow' || now - Date.parse(x.created_at ?? '') < 120 * DAY))
      .map((x) => {
        const n = camCount.get(x.id ?? '') ?? 0;
        const stage = stageOf(x, n, surveyState.get(x.id ?? '') ?? 'none');
        return { tenant: x, stage, cameras: n, stalled: isStalled(x, stage, now) };
      });
  }, [tenants.data, cams.data, surveys.data, now]);

  const move = useMutation({
    mutationFn: ({ tenant, to }: { tenant: Tenant; to: Stage }) =>
      patch('/tenants/{id}', { params: { id: tenant.id ?? '' }, body: { settings: { ...asRecord(tenant.settings), onboarding_stage: to, onboarding_stage_at: new Date().toISOString() } as never } }),
    onMutate: async ({ tenant, to }) => {
      await qc.cancelQueries({ queryKey: ['tenants', 'platform', 'all'] });
      const prev = qc.getQueryData<Tenant[]>(['tenants', 'platform', 'all']);
      qc.setQueryData<Tenant[]>(['tenants', 'platform', 'all'], (old) => old?.map((x) => (x.id === tenant.id ? { ...x, settings: { ...asRecord(x.settings), onboarding_stage: to, onboarding_stage_at: new Date().toISOString() } as never } : x)));
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['tenants', 'platform', 'all'], ctx.prev);
      toast.error(t('moveFailed'));
    },
    onSuccess: (_x, { tenant, to }) => {
      const from = cards.find((c) => c.tenant.id === tenant.id)?.stage;
      setAnnounce(t('moved', { name: tenant.name ?? '', stage: t(`stages.${to}`) }));
      toast.success(t('moved', { name: tenant.name ?? '', stage: t(`stages.${to}`) }), {
        action: from ? { label: tk('undo'), onClick: () => move.mutate({ tenant: { ...tenant, settings: { ...asRecord(tenant.settings), onboarding_stage: to } as never }, to: from }) } : undefined,
      });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['tenants'] }),
  });

  const loading = tenants.isPending || cams.isPending;
  const stalled = cards.filter((c) => c.stalled).length;

  return (
    <div data-testid="onboarding">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        meta={
          stalled ? (
            <Badge tone="warning">
              <AlarmClock className="size-3" aria-hidden />
              {t('stalledCount', { n: stalled, days: STALL_DAYS })}
            </Badge>
          ) : null
        }
        actions={
          canWrite ? (
            <Link href="/admin/tenants/new" className={buttonVariants({ size: 'sm' })}>
              <Plus aria-hidden />
              {t('add')}
            </Link>
          ) : null
        }
      />
      <WriteGuard canWrite={canWrite} className="mb-4" />
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      {tenants.error && !tenants.data ? (
        <ErrorState error={tenants.error} onRetry={() => void tenants.refetch()} />
      ) : (
        <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
          <ol className="grid min-w-[60rem] grid-cols-5 gap-3" aria-label={t('board')}>
            {STAGES.map((stage, si) => {
              const col = cards.filter((c) => c.stage === stage);
              return (
                <li key={stage} className="flex min-w-0 flex-col rounded-xl border border-border bg-surface-2/40" data-testid={`stage-${stage}`}>
                  <h2 className="flex items-center gap-2 border-b border-border-subtle px-3 py-2.5 text-[13px] font-semibold">
                    {t(`stages.${stage}`)}
                    <span className="tabular rounded-full bg-surface-3 px-1.5 text-xs font-normal text-muted-foreground">{col.length}</span>
                  </h2>
                  <p className="px-3 pt-2 text-xs text-faint">{t(`stageHint.${stage}`)}</p>
                  {loading ? (
                    <LoadingRegion className="grid gap-2 p-3">
                      <Skeleton className="h-20 w-full" />
                      <Skeleton className="h-20 w-full" />
                    </LoadingRegion>
                  ) : (
                    <ul className="grid content-start gap-2 p-3" aria-label={t(`stages.${stage}`)}>
                      {col.length === 0 ? <li className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-faint">{t('emptyStage')}</li> : null}
                      {col.map(({ tenant: x, cameras, stalled: st }) => {
                        const sub = subs.data?.find((s) => s.tenant_id === x.id);
                        return (
                          <li key={x.id} data-testid="onboarding-card" className={cn('grid gap-2 rounded-lg border bg-surface p-3 shadow-card', st ? 'border-warning/50' : 'border-border')}>
                            <div className="flex items-start gap-2">
                              <Link href={`/admin/tenants/${x.id}`} className="min-w-0 flex-1 text-[13px] font-medium leading-snug hover:underline">
                                {x.name}
                              </Link>
                              {st ? (
                                <Badge size="sm" tone="warning">
                                  {t('stalled')}
                                </Badge>
                              ) : null}
                            </div>
                            <p className="text-xs text-faint">
                              {tenantCity(x)} · {t('cameras', { n: cameras })}
                              {sub?.dealer_id ? ` · ${look.dealerName(sub.dealer_id)}` : ''}
                            </p>
                            {x.status === 'shadow' && x.shadow_mode_until ? (
                              <p className="text-xs">
                                <span className="text-muted-foreground">{t('shadowEnds')} </span>
                                <Countdown to={x.shadow_mode_until} overdueLabel={t('shadowOver')} />
                              </p>
                            ) : null}
                            {canWrite ? (
                              <div className="flex justify-end gap-1">
                                <IconButton label={t('moveBack', { name: x.name ?? '' })} size="xs" variant="ghost" disabled={si === 0 || !online || move.isPending} onClick={() => move.mutate({ tenant: x, to: STAGES[si - 1]! })}>
                                  <ChevronLeft aria-hidden className="rtl:rotate-180" />
                                </IconButton>
                                <IconButton label={t('moveNext', { name: x.name ?? '' })} size="xs" variant="secondary" disabled={si === STAGES.length - 1 || !online || move.isPending} onClick={() => move.mutate({ tenant: x, to: STAGES[si + 1]! })}>
                                  <ChevronRight aria-hidden className="rtl:rotate-180" />
                                </IconButton>
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}

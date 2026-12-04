'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Gem, Lock, Truck, WifiOff } from 'lucide-react';
import { api, get } from '@/lib/api/client';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { RadioGroup } from '@/components/ds/controls';
import { Stepper } from '@/components/ds/progress';
import { ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { RadioCard } from '@/features/auth-shared-kit/radio-card';
import { store, useOnline } from '@/features/auth-shared-kit/hooks';
import { CamerasStep, RecipientsStep, RecorderStep, RulesStep, SiteStep, TestStep } from './steps';
import { OPTIONAL, resumeStep, STEPS, stepDone, WELCOME_KEY, type LocalProgress, type StepId, type Vertical } from './model';

export const WELCOME_QK = ['welcome'] as const;

function readLocal(key: string): LocalProgress {
  try {
    const v = JSON.parse(store.get(key) ?? 'null') as Partial<LocalProgress> | null;
    return { vertical: v?.vertical === 'jewellery' || v?.vertical === 'logistics' ? v.vertical : undefined, skipped: Array.isArray(v?.skipped) ? v.skipped : [], done: Array.isArray(v?.done) ? v.done : [] };
  } catch {
    return { skipped: [], done: [] };
  }
}

/** Shared props every step receives. */
export interface StepProps {
  vertical: Vertical;
  siteId: string | null;
  writeBlocked: boolean;
  onNext: () => void;
  onSkip?: (() => void) | undefined;
}

/**
 * /welcome — first-run setup. Resumes at the first step the server says is missing (sites, recorders,
 * cameras, rule configs); only skipped optional steps and "recipients sent" live on this device.
 */
export function WelcomeView() {
  const t = useTranslations('onboarding');
  const router = useRouter();
  const qc = useQueryClient();
  const { me, activeTenant, readOnly } = useMe();
  const online = useOnline();
  const key = `${WELCOME_KEY}:${me.active_tenant_id ?? 'none'}:${me.user.id}`;
  const [local, setLocal] = useState<LocalProgress | null>(null);
  const [step, setStep] = useState<StepId | null>(null);
  const [chosenSite, setChosenSite] = useState<string | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is client-only; read once after mount
    setLocal(readLocal(key));
  }, [key]);

  const sitesQ = useQuery({ queryKey: [...WELCOME_QK, 'sites'], queryFn: () => api.sites() });
  const sites = sitesQ.data?.items ?? [];
  const siteId = chosenSite ?? sites.find((s) => s.status === 'onboarding' || s.status === 'shadow')?.id ?? sites[0]?.id ?? null;
  const site = sites.find((s) => s.id === siteId) ?? null;
  const recQ = useQuery({ queryKey: [...WELCOME_QK, 'recorders', siteId], queryFn: () => get('/recorders', { query: { site_id: siteId ?? undefined, limit: 50 } }), enabled: Boolean(siteId) });
  const camQ = useQuery({ queryKey: [...WELCOME_QK, 'cameras', siteId], queryFn: () => get('/cameras', { query: { site_id: siteId ?? undefined, limit: 100 } }), enabled: Boolean(siteId) });
  const ruleQ = useQuery({ queryKey: [...WELCOME_QK, 'rules', siteId], queryFn: () => get('/rule-configs', { query: { site_id: siteId ?? undefined, limit: 100 } }), enabled: Boolean(siteId) });

  const loading = sitesQ.isPending || local === null || (Boolean(siteId) && (recQ.isPending || camQ.isPending || ruleQ.isPending));
  const progress = { sites: sites.length, recorders: recQ.data?.items.length ?? 0, cameras: camQ.data?.items.length ?? 0, rules: ruleQ.data?.items.length ?? 0 };
  const vertical: Vertical = local?.vertical ?? (activeTenant?.vertical === 'logistics' ? 'logistics' : 'jewellery');
  const current: StepId = step ?? (local ? resumeStep(progress, local) : 'business');
  const index = STEPS.indexOf(current);
  const writeBlocked = readOnly || !online;

  const save = (next: LocalProgress) => {
    setLocal(next);
    store.set(key, JSON.stringify(next));
  };
  const refresh = () => void qc.invalidateQueries({ queryKey: WELCOME_QK });
  const go = (id: StepId) => {
    setStep(id);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const next = (from: StepId, mark?: 'done' | 'skipped') => {
    const l = local ?? { skipped: [], done: [] };
    if (mark) save({ ...l, [mark]: [...new Set([...l[mark], from])], ...(mark === 'done' ? { skipped: l.skipped.filter((s) => s !== from) } : {}) });
    refresh();
    const i = STEPS.indexOf(from);
    go(STEPS[Math.min(i + 1, STEPS.length - 1)]!);
  };
  const finish = () => {
    save({ ...(local ?? { skipped: [] }), done: [...new Set([...(local?.done ?? []), 'test' as const])] });
    router.push('/dashboard');
  };
  const stepProps = (id: StepId): StepProps => ({
    vertical,
    siteId,
    writeBlocked,
    onNext: () => next(id, OPTIONAL.includes(id) || id === 'test' ? 'done' : undefined),
    onSkip: OPTIONAL.includes(id) ? () => next(id, 'skipped') : undefined,
  });

  return (
    <div className="mx-auto w-full max-w-5xl" data-testid="welcome">
      <header className="relative mb-6 overflow-hidden rounded-2xl border border-brand-line bg-gradient-to-br from-accent via-surface to-surface p-5 sm:p-7">
        <div aria-hidden className="pointer-events-none absolute -end-16 -top-16 size-56 rounded-full bg-primary/10 blur-3xl" />
        <p className="text-2xs font-semibold uppercase tracking-wider text-primary">{t('eyebrow')}</p>
        <h1 className="mt-1 text-xl font-semibold tracking-tight sm:text-2xl">{t('title', { name: me.user.full_name.split(' ')[0] ?? '' })}</h1>
        <p className="mt-1 max-w-2xl text-[13px] leading-5 text-muted-foreground">{t('subtitle', { tenant: activeTenant?.name ?? '' })}</p>
        {local && !loading ? (
          <p className="mt-3 inline-flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="welcome-resume">
            <Badge tone="brand" size="sm">
              {t('progress', { done: STEPS.filter((s) => stepDone(s, progress, local)).length, total: STEPS.length })}
            </Badge>
            {progress.sites > 0 ? t('resumed') : t('fresh')}
          </p>
        ) : null}
      </header>
      {readOnly ? (
        <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning" data-testid="welcome-readonly">
          <Lock className="size-4 shrink-0" aria-hidden />
          {t('readOnly')}
        </p>
      ) : !online ? (
        <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-border-strong bg-surface-3 px-3 py-2 text-xs" data-testid="welcome-offline">
          <WifiOff className="size-4 shrink-0" aria-hidden />
          {t('offline')}
        </p>
      ) : null}
      {sitesQ.isError ? (
        <div className="rounded-xl border border-border bg-surface">
          <ErrorState error={sitesQ.error} onRetry={() => void sitesQ.refetch()} />
        </div>
      ) : loading || !local ? (
        <LoadingRegion label={t('loading')} className="grid gap-4 lg:grid-cols-[14rem_1fr]">
          <Skeleton className="h-72 rounded-xl" />
          <Skeleton className="h-96 rounded-xl" />
        </LoadingRegion>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[14rem_1fr]">
          <nav aria-label={t('steps')} className="rounded-xl border border-border bg-surface p-4 lg:sticky lg:top-20">
            <div className="lg:hidden">
              <p className="mb-2 text-xs font-medium text-muted-foreground">{t('stepOf', { n: index + 1, total: STEPS.length, name: t(`step.${current}.label`) })}</p>
              <div className="flex gap-1" aria-hidden>
                {STEPS.map((s, i) => (
                  <span key={s} className={i <= index ? 'h-1 flex-1 rounded-full bg-primary' : 'h-1 flex-1 rounded-full bg-border'} />
                ))}
              </div>
            </div>
            <div className="hidden lg:block">
              <Stepper orientation="vertical" label={t('steps')} current={index} steps={STEPS.map((s) => ({ id: s, label: t(`step.${s}.label`), description: local.skipped.includes(s) && !stepDone(s, progress, local) ? t('skipped') : OPTIONAL.includes(s) ? t('optional') : undefined }))} />
            </div>
            {index > 0 ? (
              <div className="mt-3 border-t border-border-subtle pt-3">
                <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => go(STEPS[index - 1] as StepId)}>
                  {t('back', { name: t(`step.${STEPS[index - 1] as StepId}.label`) })}
                </Button>
              </div>
            ) : null}
          </nav>
          <section aria-labelledby="step-title" className="min-w-0 rounded-xl border border-border bg-surface p-4 shadow-card sm:p-6" data-testid={`step-${current}`}>
            <p className="text-2xs font-semibold uppercase tracking-wide text-faint">{t('stepCount', { n: index + 1, total: STEPS.length })}</p>
            <h2 id="step-title" className="mt-1 text-lg font-semibold tracking-tight" tabIndex={-1}>
              {t(`step.${current}.title`)}
            </h2>
            <p className="mt-1 text-[13px] leading-5 text-muted-foreground">{t(`step.${current}.hint`)}</p>
            <div className="mt-5">
              {current === 'business' ? (
                <BusinessStep value={vertical} onChange={(v) => save({ ...local, vertical: v })} onNext={() => next('business')} />
              ) : current === 'site' ? (
                <SiteStep {...stepProps('site')} sites={sites} site={site} onChoose={setChosenSite} onCreated={(id) => { setChosenSite(id); refresh(); }} />
              ) : current === 'recorder' ? (
                <RecorderStep {...stepProps('recorder')} recorders={recQ.data?.items ?? []} onSaved={refresh} />
              ) : current === 'cameras' ? (
                <CamerasStep {...stepProps('cameras')} recorder={recQ.data?.items[0] ?? null} cameras={camQ.data?.items ?? []} onSaved={refresh} />
              ) : current === 'rules' ? (
                <RulesStep {...stepProps('rules')} site={site} configured={ruleQ.data?.items ?? []} onSaved={refresh} />
              ) : current === 'recipients' ? (
                <RecipientsStep {...stepProps('recipients')} />
              ) : (
                <TestStep {...stepProps('test')} site={site} cameras={camQ.data?.items ?? []} onNext={finish} />
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function BusinessStep({ value, onChange, onNext }: { value: Vertical; onChange: (v: Vertical) => void; onNext: () => void }) {
  const t = useTranslations('onboarding.business');
  return (
    <div className="grid gap-5">
      <RadioGroup value={value} onValueChange={(v) => onChange(v as Vertical)} aria-label={t('label')} className="grid gap-3 sm:grid-cols-2">
        <RadioCard value="jewellery" icon={<Gem />} title={t('jewellery')} hint={t('jewelleryHint')} />
        <RadioCard value="logistics" icon={<Truck />} title={t('logistics')} hint={t('logisticsHint')} />
      </RadioGroup>
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <Building2 className="mt-0.5 size-4 shrink-0" aria-hidden />
        {t('note')}
      </p>
      <div className="flex justify-end">
        <Button onClick={onNext} data-testid="welcome-next">
          {t('continue')}
        </Button>
      </div>
    </div>
  );
}

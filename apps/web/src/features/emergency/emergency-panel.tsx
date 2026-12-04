'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { BellOff, PauseCircle, ShieldAlert, Siren, TrendingUp, XCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { EMERGENCY_ACTIONS, type Emergency, type EmergencyAction, type Page } from '@/lib/api/types';
import { useNames, useSites } from '@/lib/api/hooks';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { cn } from '@/lib/utils';
import { useHydrationSafe } from '@/lib/api/hydration-safe';

const ICONS: Record<EmergencyAction, typeof Siren> = { mute: BellOff, pause_analysis: PauseCircle, force_escalate: TrendingUp, lockdown: ShieldAlert, panic: Siren };
const DURATIONS: Record<EmergencyAction, number[]> = {
  mute: [15, 30, 60, 120, 240],
  pause_analysis: [15, 30, 60, 120, 240],
  force_escalate: [30, 60, 120],
  lockdown: [60, 120, 240, 480, 720],
  panic: [15, 30, 60],
};

/** Emergency controls (mute / pause / force-escalate / lockdown / panic). Every action needs a reason, auto-expires and is audited. */
export function EmergencyPanel({ scope }: { scope: 'tenant' | 'global' }) {
  const t = useTranslations('emergency');
  const qc = useQueryClient();
  const { can } = useMe();
  const isGlobal = scope === 'global';
  const sites = useSites(!isGlobal);
  const names = useNames(!isGlobal);
  const scopeName = (e: Emergency) => (e.scope.type === 'global' ? t('global') : e.site_id || e.scope.site_id ? names.site(e.site_id ?? e.scope.site_id) || t('site') : t('wholeBusiness'));
  const [target, setTarget] = useState<string>(isGlobal ? 'global' : 'tenant');
  const key = ['emergency', isGlobal ? 'global' : 'active'];
  // The shell's emergency banner fills the same cache before the page hydrates (see hydration-safe.ts).
  const states = useHydrationSafe(useQuery({ queryKey: key, queryFn: () => (isGlobal ? api.admin.emergencies() : api.emergencies()), select: (p) => p.items, refetchInterval: 15_000 }));
  const canTrigger = isGlobal ? can('admin:emergency') : can('emergency:trigger');
  const known = (a: string): a is EmergencyAction => (EMERGENCY_ACTIONS as readonly string[]).includes(a);
  const label = (a: string) => (known(a) ? t(`actions.${a}.label`) : a);

  const trigger = useMutation({
    mutationFn: ({ action, reason, durationMin }: { action: EmergencyAction; reason: string; durationMin: number }) =>
      api.triggerEmergency({
        action,
        reason,
        duration_minutes: durationMin,
        scope: target === 'global' ? 'global' : target === 'tenant' ? 'tenant' : 'site',
        ...(target === 'global' || target === 'tenant' ? {} : { site_id: target }),
      }),
    onSuccess: (s) => {
      qc.setQueryData<Page<Emergency>>(key, (p) => ({ items: [s, ...(p?.items ?? [])] }));
      void qc.invalidateQueries({ queryKey: ['emergency'] });
      toast.success(t('activated', { action: label(s.action) }));
    },
  });
  const clear = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.endEmergency(id, reason),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['emergency'] });
      toast.success(t('cleared'));
    },
  });

  return (
    <>
      <PageHeader title={isGlobal ? t('globalTitle') : t('title')} description={isGlobal ? t('globalSubtitle') : t('subtitle')} />
      <Card className="mb-5">
        <CardHeader>
          <CardTitle>{t('active')}</CardTitle>
        </CardHeader>
        <CardContent>
          <QueryView query={states} rows={2} empty={<EmptyState title={t('noneActive')} description={t('noneActiveHint')} />}>
            {(list) => (
              <ul className="grid gap-2" data-testid="active-emergencies">
                {list.map((s) => {
                  const Icon = known(s.action) ? ICONS[s.action] : Siren;
                  return (
                    <li key={s.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
                      <Icon className="size-5 text-destructive" aria-hidden />
                      <div className="grid min-w-0 flex-1 gap-0.5">
                        <p className="font-medium">
                          {label(s.action)} · <span className="text-muted-foreground">{scopeName(s)}</span>
                          {s.status === 'calling' ? <Badge tone="danger" className="ms-2">{t('calling')}</Badge> : null}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          “{s.reason ?? ''}” · {t('expires')} <Time value={s.expires_at ?? s.until ?? null} mode="relative" />
                          {s.clips_requested ? ` · ${t('clipsRequested', { count: s.clips_requested })}` : ''}
                        </p>
                        {s.callees.length ? (
                          <ul className="mt-1 flex flex-wrap gap-2 text-xs" aria-label={t('callees')}>
                            {s.callees.map((c, i) => (
                              <li key={`${c.user_id ?? c.name}-${i}`}><Badge tone={c.status === 'answered' || c.status === 'delivered' ? 'success' : c.status === 'failed' || c.status === 'no_answer' ? 'danger' : 'neutral'}>{c.name} · {t(`calleeStatus.${c.status}`)}</Badge></li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                      {canTrigger ? (
                        <ConfirmDialog
                          trigger={<Button size="sm" variant="outline"><XCircle aria-hidden /> {t('clear')}</Button>}
                          title={t('clearTitle', { action: label(s.action) })}
                          confirmLabel={t('clear')}
                          requireReason
                          onConfirm={({ reason }) => clear.mutateAsync({ id: s.id, reason })}
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </QueryView>
        </CardContent>
      </Card>

      {canTrigger ? (
        <>
          {!isGlobal ? (
            <div className="mb-4 grid max-w-sm gap-1">
              <Label htmlFor="em-scope">{t('scope')}</Label>
              <Select id="em-scope" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="tenant">{t('wholeBusiness')}</option>
                {sites.data?.map((s) => <option key={s.id} value={s.id ?? ''}>{s.name}</option>)}
              </Select>
            </div>
          ) : null}
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {EMERGENCY_ACTIONS.filter((a) => !(isGlobal && a === 'panic')).map((a) => {
              const Icon = ICONS[a];
              const danger = a === 'panic' || a === 'lockdown';
              return (
                <li key={a} className={cn('flex flex-col gap-3 rounded-lg border bg-surface p-4 shadow-card', danger && 'border-destructive/40')}>
                  <div className="flex items-center gap-2">
                    <Icon className={cn('size-5', danger ? 'text-destructive' : 'text-primary')} aria-hidden />
                    <h2 className="font-semibold">{t(`actions.${a}.label`)}</h2>
                  </div>
                  <p className="flex-1 text-sm text-muted-foreground">{t(`actions.${a}.description`)}</p>
                  <ConfirmDialog
                    trigger={
                      <Button variant={danger ? 'destructive' : 'outline'} data-testid={`emergency-${a}`}>
                        {t(`actions.${a}.cta`)}
                      </Button>
                    }
                    title={t('confirmTitle', { action: t(`actions.${a}.label`) })}
                    description={t(`actions.${a}.confirm`)}
                    confirmLabel={t(`actions.${a}.cta`)}
                    destructive={danger}
                    requireReason
                    durations={DURATIONS[a]}
                    {...(a === 'panic' || (isGlobal && a !== 'force_escalate') ? { confirmPhrase: a === 'panic' ? 'PANIC' : 'GLOBAL' } : {})}
                    onConfirm={({ reason, durationMin }) => trigger.mutateAsync({ action: a, reason, durationMin: durationMin ?? 60 })}
                  />
                </li>
              );
            })}
          </ul>
          <p className="mt-4 text-xs text-muted-foreground">{t('auditNote')}</p>
        </>
      ) : (
        <Badge>{t('readOnly')}</Badge>
      )}
    </>
  );
}

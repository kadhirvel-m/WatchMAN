'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { BellOff, Globe, Lock, OctagonPause, Siren, Square } from 'lucide-react';
import { del, get, post } from '@/lib/api/client';
import type { Emergency } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Field, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { Countdown, LabeledControl, NativeSelect, PanelCard, ReasonDialog, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { useLookups } from '@/features/admin-shared/queries';

export const GLOBAL_ACTIONS = ['mute', 'pause_analysis', 'force_escalate', 'lockdown'] as const;
type Action = (typeof GLOBAL_ACTIONS)[number];
export const DURATIONS = [15, 30, 60, 120, 240, 480, 1440];
/** Phrase the operator must type to fire a platform-wide action. */
export const PHRASE: Record<Action, string> = { mute: 'MUTE ALL', pause_analysis: 'PAUSE ALL', force_escalate: 'ESCALATE ALL', lockdown: 'LOCKDOWN ALL' };
const ICON: Record<string, typeof BellOff> = { mute: BellOff, pause_analysis: OctagonPause, force_escalate: Siren, lockdown: Lock, panic: Siren };

export const triggerSchema = z.object({
  action: z.enum(GLOBAL_ACTIONS),
  duration: z.coerce.number<string | number>().int().refine((n) => DURATIONS.includes(n), 'duration'),
  reason: z.string().trim().min(10, 'reason').max(300, 'tooLong'),
});

const KEY = ['admin', 'emergency'] as const;
const isLive = (e: Emergency) => e.status === 'active' || e.status === 'calling';

export function EmergencyView() {
  const t = useTranslations('globalEmergency');
  const tk = useTranslations('adminKit');
  const qc = useQueryClient();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:emergency') && online;
  const look = useLookups();
  const q = useQuery({ queryKey: KEY, queryFn: async () => (await get('/emergency', { query: { include_ended: true } as never })).items, refetchInterval: 15_000 });
  const [confirm, setConfirm] = useState<z.output<typeof triggerSchema> | null>(null);
  type In = z.input<typeof triggerSchema>;
  type Out = z.output<typeof triggerSchema>;
  const form = useForm<In, unknown, Out>({ resolver: zodResolver(triggerSchema), defaultValues: { action: 'mute', duration: 60, reason: '' } });
  const fire = useMutation({
    mutationFn: (v: Out) => post('/emergency', { body: { action: v.action, scope: 'global', duration_minutes: v.duration, reason: v.reason } }),
    onSuccess: (e) => {
      qc.setQueryData<Emergency[]>(KEY, (xs) => [e, ...(xs ?? [])]);
      form.reset();
      toast.success(t('fired', { action: t(`actions.${e.action}`) }));
    },
  });
  const end = useMutation({
    mutationFn: ({ e, reason }: { e: Emergency; reason: string }) => del('/emergency/{id}', { params: { id: e.id }, query: { reason } }),
    onSuccess: (e) => {
      qc.setQueryData<Emergency[]>(KEY, (xs) => xs?.map((x) => (x.id === e.id ? e : x)));
      toast.success(t('ended', { action: t(`actions.${e.action}`) }));
    },
  });
  const all = q.data ?? [];
  const live = all.filter(isLive);
  const liveGlobal = live.filter((e) => e.scope.type === 'global');
  const history = all.filter((e) => !isLive(e)).slice(0, 20);
  const fe = form.formState.errors;
  const action = useWatch({ control: form.control, name: 'action' });
  const label = (a: string) => (t.has(`actions.${a}`) ? t(`actions.${a}`) : a);
  const scopeOf = (e: Emergency) => (e.scope.type === 'global' ? t('scope.global') : `${t(`scope.${e.scope.type}`)} · ${look.tenantName(e.tenant_id)}`);
  return (
    <div data-testid="global-emergency">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <WriteGuard canWrite={can('admin:emergency')} className="mb-4" />
      {liveGlobal.length ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 bg-destructive-muted px-4 py-3 text-sm text-destructive">
          <Globe aria-hidden className="size-4" />
          <span className="font-medium">{t('banner', { n: liveGlobal.length })}</span>
          <span>{liveGlobal.map((e) => label(e.action)).join(' · ')}</span>
        </div>
      ) : null}
      <div className="grid items-start gap-4 xl:grid-cols-[3fr_2fr]">
        <PanelCard title={t('active')} description={t('activeHint')} query={q} bodyClassName="p-0">
          {live.length === 0 ? (
            <EmptyState title={t('none')} description={t('noneHint')} />
          ) : (
            <ul className="divide-y divide-border">
              {live.map((e) => {
                const Icon = ICON[e.action] ?? Siren;
                return (
                  <li key={e.id} className="grid gap-2 p-4 sm:grid-cols-[auto_1fr_auto] sm:items-center" data-testid="emergency-active">
                    <span aria-hidden className={cn('grid size-9 place-items-center rounded-lg', e.scope.type === 'global' ? 'bg-destructive-muted text-destructive' : 'bg-warning-bg text-warning')}><Icon className="size-4" /></span>
                    <div className="grid min-w-0 gap-0.5">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{label(e.action)}</span>
                        <Badge size="sm" tone={e.scope.type === 'global' ? 'danger' : 'warning'}>{scopeOf(e)}</Badge>
                      </span>
                      <span className="text-sm text-muted-foreground">{e.reason}</span>
                      <span className="text-xs text-faint">
                        {t('started')} <Time value={e.started_at ?? e.created_at ?? null} mode="relative" />
                        {' · '}{t('expires')} <Countdown to={e.expires_at ?? e.until} overdueLabel={t('expiring')} />
                      </span>
                    </div>
                    <ReasonDialog
                      trigger={<Button size="sm" variant="secondary" disabled={!canWrite}><Square aria-hidden />{t('endNow')}</Button>}
                      title={t('endTitle', { action: label(e.action) })}
                      description={t('endBody')}
                      confirmLabel={t('endNow')}
                      tone="default"
                      onConfirm={({ reason }) => end.mutateAsync({ e, reason })}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </PanelCard>
        <PanelCard title={t('trigger')} icon={<Siren />}>
          <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => setConfirm(v))}>
            <p className="text-xs text-muted-foreground">{t('triggerHint')}</p>
            <fieldset className="grid gap-2" disabled={!canWrite}>
              <legend className="mb-1 text-sm font-medium">{t('action')}</legend>
              {GLOBAL_ACTIONS.map((a) => {
                const Icon = ICON[a]!;
                return (
                  <label key={a} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm', action === a ? 'border-brand-line bg-accent' : 'border-border')}>
                    <input type="radio" value={a} {...form.register('action')} className="mt-1 accent-[var(--primary)]" />
                    <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                    <span className="grid gap-0.5"><span className="font-medium">{label(a)}</span><span className="text-xs text-muted-foreground">{t(`actionHint.${a}`)}</span></span>
                  </label>
                );
              })}
            </fieldset>
            <LabeledControl label={t('duration')} htmlFor="em-dur">
              <NativeSelect id="em-dur" {...form.register('duration')} disabled={!canWrite}>
                {DURATIONS.map((d) => <option key={d} value={d}>{d < 60 ? tk('minutes', { n: d }) : t('hours', { n: d / 60 })}</option>)}
              </NativeSelect>
              <span className="text-xs text-faint">{t('autoExpiry')}</span>
            </LabeledControl>
            <Field label={t('reason')} hint={t('reasonHint')} error={fe.reason ? t(`errors.${fe.reason.message === 'tooLong' ? 'tooLong' : 'reason'}`) : undefined}>
              {(p) => <Textarea {...p} rows={3} {...form.register('reason')} disabled={!canWrite} />}
            </Field>
            <Button type="submit" variant="destructive" disabled={!canWrite} data-testid="emergency-trigger">{t('review')}</Button>
          </form>
        </PanelCard>
      </div>
      <PanelCard title={t('history')} className="mt-4" query={q} bodyClassName="p-0">
        {history.length === 0 ? (
          <EmptyState title={t('noHistory')} />
        ) : (
          <Table label={t('history')}>
            <THead><TR><TH>{t('cols.action')}</TH><TH>{t('cols.scope')}</TH><TH>{t('cols.reason')}</TH><TH>{t('cols.started')}</TH><TH>{t('cols.ended')}</TH><TH>{t('cols.status')}</TH></TR></THead>
            <TBody>
              {history.map((e) => (
                <TR key={e.id}>
                  <TD className="font-medium">{label(e.action)}</TD>
                  <TD className="text-xs">{scopeOf(e)}</TD>
                  <TD className="max-w-xs truncate text-sm text-muted-foreground">{e.reason}</TD>
                  <TD><Time value={e.started_at ?? e.created_at ?? null} className="whitespace-nowrap text-xs" /></TD>
                  <TD><Time value={e.ended_at ?? e.expires_at ?? null} className="whitespace-nowrap text-xs" /></TD>
                  <TD><Badge size="sm" tone="neutral">{t.has(`status.${e.status}`) ? t(`status.${e.status}`) : e.status}</Badge></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </PanelCard>
      <p className="mt-3 text-xs text-muted-foreground">{t('tenantNote')} <Link href="/admin/tenants" className="underline">{t('tenantsLink')}</Link></p>
      <ReasonDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        requireReason={false}
        title={confirm ? t('confirmTitle', { action: label(confirm.action) }) : ''}
        description={confirm ? t('confirmBody', { action: label(confirm.action), duration: confirm.duration < 60 ? tk('minutes', { n: confirm.duration }) : t('hours', { n: confirm.duration / 60 }) }) : ''}
        confirmLabel={t('fire')}
        confirmPhrase={confirm ? PHRASE[confirm.action] : undefined}
        testId="emergency-confirm"
        onConfirm={() => confirm && fire.mutateAsync(confirm)}
      />
    </div>
  );
}

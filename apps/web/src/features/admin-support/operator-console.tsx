'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { CheckCircle2, Headset, ListChecks, Siren, Timer } from 'lucide-react';
import { get, post } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { pickLocale } from '@/lib/api/json';
import { cn } from '@/lib/utils';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Field, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { SegmentedControl } from '@/components/ds/tabs';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { Countdown, PanelCard, WriteGuard, useOnline } from '@/features/admin-shared/components';

type QueueItem = ResponseOf<'/admin/operator/queue', 'get'>['items'][number];
export const DISPOSITIONS = ['real_police_called', 'real_owner_handled', 'false_alarm', 'no_response', 'test', 'other'] as const;
const KEY = ['admin', 'operator-queue'] as const;

export const dispositionSchema = z
  .object({ code: z.enum(DISPOSITIONS, { message: 'code' }), note: z.string().trim().max(2000, 'long'), talk_down: z.boolean(), called_customer: z.boolean() })
  .refine((v) => !(v.code === 'real_police_called' || v.code === 'other') || v.note.length >= 5, { path: ['note'], message: 'noteRequired' });

/** Waiting items first, by priority, then the earliest SLA. */
export function sortQueue(items: readonly QueueItem[]): QueueItem[] {
  const rank = (s: string) => (s === 'waiting' ? 0 : s === 'claimed' ? 1 : 2);
  return [...items].sort((a, b) => rank(a.status) - rank(b.status) || a.priority - b.priority || a.sla_due_at.localeCompare(b.sla_due_at));
}

export function OperatorConsole() {
  const t = useTranslations('operatorConsole');
  const f = useFormatter();
  const locale = useLocale();
  const now = useNow({ updateInterval: 5_000 }).getTime();
  const { can } = useMe();
  const q = useQuery({ queryKey: KEY, queryFn: async () => (await get('/admin/operator/queue')).items, refetchInterval: 10_000 });
  const [filter, setFilter] = useState<'waiting' | 'done' | 'all'>('waiting');
  const items = useMemo(() => sortQueue(q.data ?? []).filter((i) => (filter === 'all' ? true : filter === 'done' ? i.status === 'done' : i.status !== 'done')), [q.data, filter]);
  const [sel, setSel] = useState<string | null>(null);
  const current = items.find((i) => i.id === sel) ?? items[0];
  const waiting = (q.data ?? []).filter((i) => i.status !== 'done');
  const done = (q.data ?? []).filter((i) => i.status === 'done');
  return (
    <div data-testid="operator-console">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <WriteGuard canWrite={can('admin:support')} className="mb-4" />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('stats.waiting')} icon={<Siren />} loading={q.isPending} value={f.number(waiting.length)} hint={t('stats.critical', { n: waiting.filter((i) => i.severity === 'critical').length })} emphasis={waiting.length > 0 ? 'danger' : undefined} />
        <Stat label={t('stats.breached')} icon={<Timer />} loading={q.isPending} value={f.number(waiting.filter((i) => Date.parse(i.sla_due_at) < now).length)} hint={t('stats.breachedHint')} />
        <Stat label={t('stats.done')} icon={<CheckCircle2 />} loading={q.isPending} value={f.number(done.length)} hint={t('stats.doneHint')} />
        <Stat label={t('stats.real')} icon={<ListChecks />} loading={q.isPending} value={f.number(done.filter((i) => i.disposition === 'real_police_called' || i.disposition === 'real_owner_handled').length)} hint={t('stats.realHint', { n: done.filter((i) => i.disposition === 'false_alarm').length })} />
      </section>
      {q.isPending ? <Skeleton className="h-96" /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,22rem)_1fr]">
          <Card className="min-w-0 overflow-hidden">
            <div className="border-b border-border p-3">
              <SegmentedControl label={t('show')} value={filter} onValueChange={(v) => setFilter(v as typeof filter)} options={(['waiting', 'done', 'all'] as const).map((v) => ({ value: v, label: t(`filters.${v}`) }))} />
            </div>
            {items.length === 0 ? <EmptyState title={t(`empty.${filter}`)} description={filter === 'waiting' ? t('emptyHint') : undefined} /> : (
              <ul className="max-h-[36rem] divide-y divide-border overflow-y-auto" aria-label={t('queue')}>
                {items.map((i) => {
                  const overdue = i.status !== 'done' && Date.parse(i.sla_due_at) < now;
                  return (
                    <li key={i.id}>
                      <button
                        type="button"
                        onClick={() => setSel(i.id)}
                        aria-current={current?.id === i.id ? 'true' : undefined}
                        className={cn('grid w-full gap-1 px-3 py-2.5 text-start hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset', current?.id === i.id && 'bg-accent')}
                        data-testid="operator-item"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <SeverityBadge severity={i.severity} size="sm" />
                          <span className="min-w-0 flex-1 truncate text-sm font-medium">{pickLocale(i.title, locale)}</span>
                        </span>
                        <span className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="truncate">{i.tenant_name} · {i.site_name}</span>
                          {i.status === 'done' ? <Badge size="sm" tone="success">{t(`codes.${i.disposition ?? 'other'}`)}</Badge> : <Countdown to={i.sla_due_at} overdueLabel={t('overdue')} className={cn('shrink-0 tabular', overdue ? 'font-medium text-destructive' : 'text-warning')} />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          {current ? <QueueDetail key={current.id} item={current} /> : <Card className="grid place-items-center p-10 text-sm text-muted-foreground">{t('pick')}</Card>}
        </div>
      )}
    </div>
  );
}

function QueueDetail({ item }: { item: QueueItem }) {
  const t = useTranslations('operatorConsole');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:support') && online && item.status !== 'done';
  type In = z.input<typeof dispositionSchema>;
  type Out = z.output<typeof dispositionSchema>;
  const form = useForm<In, unknown, Out>({ resolver: zodResolver(dispositionSchema), defaultValues: { code: undefined as never, note: '', talk_down: false, called_customer: false } });
  const e = form.formState.errors;
  const code = useWatch({ control: form.control, name: 'code' });
  const save = useMutation({
    mutationFn: (v: Out) => post('/admin/operator/queue/{id}/disposition', { params: { id: item.id }, body: { code: v.code, note: v.note || undefined, talk_down: v.talk_down, called_customer: v.called_customer } }),
    onSuccess: (r) => {
      qc.setQueryData<QueueItem[]>(KEY, (xs) => xs?.map((x) => (x.id === r.id ? r : x)));
      toast.success(t('saved', { code: t(`codes.${r.disposition ?? 'other'}`) }));
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <div className="grid min-w-0 content-start gap-4" data-testid="operator-detail">
      <Card className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{pickLocale(item.title, locale)}</h2>
            <p className="text-sm text-muted-foreground">{item.tenant_name} · {item.site_name}</p>
          </div>
          <div className="flex items-center gap-2">
            <SeverityBadge severity={item.severity} />
            <Badge tone="outline">{t('priority', { n: item.priority })}</Badge>
          </div>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-muted-foreground">{t('raised')}</dt><dd><Time value={item.created_at} mode="time" /></dd></div>
          <div><dt className="text-xs text-muted-foreground">{t('sla')}</dt><dd>{item.status === 'done' ? '—' : <Countdown to={item.sla_due_at} overdueLabel={t('overdue')} />}</dd></div>
          <div><dt className="text-xs text-muted-foreground">{t('alert')}</dt><dd className="font-mono text-xs">…{item.alert_id.slice(-6)}</dd></div>
        </dl>
      </Card>
      <PanelCard title={t('sop')} icon={<Headset />}>
        <p className="text-sm leading-relaxed">{pickLocale(item.sop, locale)}</p>
      </PanelCard>
      <PanelCard title={t('disposition')} description={item.status === 'done' ? t('closedAs', { code: t(`codes.${item.disposition ?? 'other'}`) }) : t('dispositionHint')}>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <fieldset className="grid gap-2" aria-describedby={e.code ? 'op-code-err' : undefined} disabled={!canWrite}>
            <legend className="mb-1 text-sm font-medium">{t('outcome')}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {DISPOSITIONS.map((c) => (
                <label key={c} className={cn('flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-sm', code === c ? 'border-brand-line bg-accent' : 'border-border')}>
                  <input type="radio" value={c} {...form.register('code')} className="mt-1 accent-[var(--primary)]" />
                  <span className="grid min-w-0"><span className="font-medium">{t(`codes.${c}`)}</span><span className="text-xs text-muted-foreground">{t(`codeHints.${c}`)}</span></span>
                </label>
              ))}
            </div>
            {e.code ? <p id="op-code-err" className="text-xs text-destructive">{t('errors.code')}</p> : null}
          </fieldset>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" {...form.register('called_customer')} disabled={!canWrite} className="size-4 accent-[var(--primary)]" />{t('calledCustomer')}</label>
            <label className="flex items-center gap-2"><input type="checkbox" {...form.register('talk_down')} disabled={!canWrite} className="size-4 accent-[var(--primary)]" />{t('talkDown')}</label>
          </div>
          <Field label={t('note')} hint={t('noteHint')} error={e.note ? t(`errors.${e.note.message === 'long' ? 'long' : 'noteRequired'}`) : undefined}>
            {(p) => <Textarea {...p} rows={3} {...form.register('note')} disabled={!canWrite} />}
          </Field>
          <div className="flex justify-end">
            <Button type="submit" loading={save.isPending} disabled={!canWrite} data-testid="operator-submit">{t('close')}</Button>
          </div>
        </form>
      </PanelCard>
    </div>
  );
}

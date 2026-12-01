'use client';
import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Search, X } from 'lucide-react';
import { api, resourceUrl } from '@/lib/api/client';
import { SEVERITIES, type EventSearch } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, LoadingState } from '@/components/common/states';
import { SeverityBadge, SEV_BAR } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { localized, cn } from '@/lib/utils';

export const eventSearchSchema = z
  .object({
    q: z.string().max(200),
    plate: z.string().max(15).regex(/^[A-Za-z0-9 ]*$/, 'plate'),
    waybill: z.string().max(32).regex(/^[A-Za-z0-9-]*$/, 'waybill'),
    from: z.string(),
    to: z.string(),
    severity: z.string(),
    site_id: z.string(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], message: 'range' });

type FormValues = z.infer<typeof eventSearchSchema>;
const EMPTY: FormValues = { q: '', plate: '', waybill: '', from: '', to: '', severity: 'all', site_id: '' };

export function EventsView() {
  const t = useTranslations('events');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const ts = useTranslations('severity');
  const locale = useLocale();
  const f = useFormatter();
  const [search, setSearch] = useState<EventSearch>({});
  const sites = useQuery({ queryKey: ['sites'], queryFn: api.sites });
  const form = useForm<FormValues>({ resolver: zodResolver(eventSearchSchema), defaultValues: EMPTY });
  const list = useInfiniteQuery({
    queryKey: ['events', search],
    queryFn: ({ pageParam }) => api.events({ ...search, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (p) => p.next_cursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const byDay = items.reduce<Record<string, typeof items>>((acc, e) => {
    const day = f.dateTime(new Date(e.started_at), 'date');
    (acc[day] ??= []).push(e);
    return acc;
  }, {});
  const err = form.formState.errors;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <form
        role="search"
        noValidate
        className="mb-5 grid gap-3 rounded-lg border bg-surface p-3 md:grid-cols-3 xl:grid-cols-4"
        onSubmit={form.handleSubmit((v) => {
          const s: EventSearch = {};
          if (v.q) s.q = v.q;
          if (v.plate) s.plate = v.plate.toUpperCase().replace(/\s/g, '');
          if (v.waybill) s.waybill = v.waybill;
          if (v.from) s.from = new Date(v.from).toISOString();
          if (v.to) s.to = new Date(v.to).toISOString();
          if (v.severity !== 'all') s.severity = v.severity as EventSearch['severity'];
          if (v.site_id) s.site_id = v.site_id;
          setSearch(s);
        })}
      >
        <Field label={t('query')} className="md:col-span-2" description={t('queryHint')}>
          <Input {...form.register('q')} placeholder={t('queryPlaceholder')} />
        </Field>
        <Field label={t('plate')} error={err.plate ? tv('plate') : undefined}>
          <Input {...form.register('plate')} placeholder="TN37CK4521" autoCapitalize="characters" />
        </Field>
        <Field label={t('waybill')} error={err.waybill ? tv('waybill') : undefined}>
          <Input {...form.register('waybill')} placeholder="LR-2026-1001" />
        </Field>
        <Field label={t('from')}>
          <Input type="datetime-local" {...form.register('from')} />
        </Field>
        <Field label={t('to')} error={err.to ? tv('range') : undefined}>
          <Input type="datetime-local" {...form.register('to')} />
        </Field>
        <Field label={t('severity')}>
          <Select {...form.register('severity')}>
            <option value="all">{t('allSeverities')}</option>
            {SEVERITIES.map((s) => <option key={s} value={s}>{ts(s)}</option>)}
          </Select>
        </Field>
        <Field label={t('site')}>
          <Select {...form.register('site_id')}>
            <option value="">{t('allSites')}</option>
            {sites.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <div className="flex items-end gap-2 md:col-span-3 xl:col-span-4">
          <Button type="submit"><Search aria-hidden /> {tc('search')}</Button>
          <Button variant="ghost" onClick={() => { form.reset(EMPTY); setSearch({}); }}><X aria-hidden /> {tc('clear')}</Button>
        </div>
      </form>

      {list.isPending ? (
        <LoadingState rows={6} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title={t('empty')} description={t('emptyHint')} />
      ) : (
        <div className="grid gap-6">
          {Object.entries(byDay).map(([day, evs]) => (
            <section key={day} aria-label={day}>
              <h2 className="sticky top-14 z-10 mb-2 bg-background/95 py-1 text-sm font-semibold text-muted-foreground backdrop-blur">{day}</h2>
              <ol className="grid gap-2 border-s ps-4">
                {evs.map((e) => {
                  const snap = resourceUrl(e.snapshot_path);
                  return (
                    <li key={e.id} className="relative flex gap-3 rounded-lg border bg-surface p-3">
                      <span aria-hidden className={cn('absolute -start-[21px] top-4 size-2.5 rounded-full', SEV_BAR[e.severity])} />
                      {snap ? (
                        // eslint-disable-next-line @next/next/no-img-element -- authenticated snapshot
                        <img src={snap} alt="" className="media hidden aspect-video w-32 shrink-0 rounded object-cover sm:block" loading="lazy" />
                      ) : null}
                      <div className="grid min-w-0 gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Time value={e.started_at} mode="time" className="text-sm font-medium" />
                          <SeverityBadge severity={e.severity} />
                          {typeof e.attributes.plate === 'string' ? <Badge className="font-mono">{e.attributes.plate}</Badge> : null}
                          {typeof e.attributes.waybill === 'string' ? <Badge tone="info">{e.attributes.waybill}</Badge> : null}
                        </div>
                        <p className="text-sm">{localized(e.caption, locale) || e.rule_id}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {e.site_name} · {e.camera_name} · {t('confidence', { pct: Math.round(e.confidence * 100) })}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
          {list.hasNextPage ? (
            <Button variant="outline" className="justify-self-center" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
              {tc('loadMore')}
            </Button>
          ) : null}
        </div>
      )}
    </>
  );
}

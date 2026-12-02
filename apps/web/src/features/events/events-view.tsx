'use client';
import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Search, X } from 'lucide-react';
import { api } from '@/lib/api/client';
import { SEVERITIES, type QueryOf } from '@/lib/api/types';
import { useNames, useSites } from '@/lib/api/hooks';
import { asRecord, asString } from '@/lib/api/json';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, LoadingState } from '@/components/common/states';
import { SeverityBadge, sevBar } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export const eventSearchSchema = z
  .object({
    q: z.string().max(200),
    plate: z.string().max(15).regex(/^[A-Za-z0-9 ]*$/, 'plate'),
    from: z.string(),
    to: z.string(),
    severity: z.string(),
    site_id: z.string(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], message: 'range' });

type FormValues = z.infer<typeof eventSearchSchema>;
const EMPTY: FormValues = { q: '', plate: '', from: '', to: '', severity: 'all', site_id: '' };
type EventQuery = QueryOf<'/events', 'get'>;

export function EventsView() {
  const t = useTranslations('events');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const ts = useTranslations('severity');
  const f = useFormatter();
  const [search, setSearch] = useState<EventQuery>({});
  const [text, setText] = useState('');
  const [plate, setPlate] = useState('');
  const sites = useSites();
  const names = useNames();
  const vehicles = useQuery({
    queryKey: ['vehicles-seen', plate, search.site_id ?? '', search.from ?? '', search.to ?? ''],
    queryFn: () => api.vehiclesSeen({ plate, site_id: search.site_id, from: search.from, to: search.to, limit: 50 }),
    enabled: Boolean(plate),
    select: (p) => p.items,
  });
  const form = useForm<FormValues>({ resolver: zodResolver(eventSearchSchema), defaultValues: EMPTY });
  const list = useInfiniteQuery({
    queryKey: ['events', search],
    queryFn: ({ pageParam }) => api.events({ ...search, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (p) => p.next_cursor ?? undefined,
  });
  const needle = text.trim().toLowerCase();
  const items = (list.data?.pages.flatMap((p) => p.items) ?? []).filter((e) => {
    if (plate && asString(asRecord(e.attributes).plate).toUpperCase() !== plate) return false;
    return !needle || `${e.caption ?? ''} ${e.rule_id ?? ''} ${names.camera(e.camera_id)}`.toLowerCase().includes(needle);
  });
  const byDay = items.reduce<Record<string, typeof items>>((acc, e) => {
    const day = f.dateTime(new Date(e.started_at ?? 0), 'date');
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
          const s: EventQuery = {};
          if (v.from) s.from = new Date(v.from).toISOString();
          if (v.to) s.to = new Date(v.to).toISOString();
          if (v.severity !== 'all') s.severity = v.severity;
          if (v.site_id) s.site_id = v.site_id;
          setText(v.q);
          setPlate(v.plate.toUpperCase().replace(/\s/g, ''));
          setSearch(s);
        })}
      >
        <Field label={t('query')} className="md:col-span-2" description={t('queryHint')}>
          <Input {...form.register('q')} placeholder={t('queryPlaceholder')} />
        </Field>
        <Field label={t('plate')} error={err.plate ? tv('plate') : undefined}>
          <Input {...form.register('plate')} placeholder="TN37CK4521" autoCapitalize="characters" />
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
            {sites.data?.map((s) => <option key={s.id} value={s.id ?? ''}>{s.name}</option>)}
          </Select>
        </Field>
        <div className="flex items-end gap-2 md:col-span-3 xl:col-span-4">
          <Button type="submit"><Search aria-hidden /> {tc('search')}</Button>
          <Button variant="ghost" onClick={() => { form.reset(EMPTY); setSearch({}); setText(''); setPlate(''); }}><X aria-hidden /> {tc('clear')}</Button>
        </div>
      </form>

      {plate && vehicles.data ? (
        <section aria-label={t('gateVisits')} className="mb-5 rounded-lg border bg-surface p-3">
          <h2 className="mb-2 text-sm font-semibold">{t('gateVisits')}</h2>
          {vehicles.data.length === 0 ? <p className="text-sm text-muted-foreground">{t('noVisits')}</p> : (
            <ul className="grid gap-1 text-sm" data-testid="vehicle-visits">
              {vehicles.data.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center gap-2">
                  <Badge className="font-mono">{v.plate}</Badge>
                  <span>{t('entered')} <Time value={v.entry_at ?? null} /></span>
                  <span className="text-muted-foreground">{v.exit_at ? <>{t('exited')} <Time value={v.exit_at} /></> : t('onSite')}</span>
                  {v.expected === false ? <Badge tone="warning">{t('unexpected')}</Badge> : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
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
                  const attrs = asRecord(e.attributes);
                  return (
                    <li key={e.id} className="relative flex gap-3 rounded-lg border bg-surface p-3">
                      <span aria-hidden className={cn('absolute -start-[21px] top-4 size-2.5 rounded-full', sevBar(e.severity))} />
                      <div className="grid min-w-0 gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Time value={e.started_at ?? null} mode="time" className="text-sm font-medium" />
                          <SeverityBadge severity={e.severity} />
                          {typeof attrs.plate === 'string' ? <Badge className="font-mono">{attrs.plate}</Badge> : null}
                          {e.verification_status === 'unverified' ? <Badge tone="warning">{t('unverified')}</Badge> : null}
                        </div>
                        <p className="text-sm">{e.caption || e.rule_id}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {names.site(e.site_id)} · {names.camera(e.camera_id)} · {t('confidence', { pct: Math.round((e.confidence ?? 0) * 100) })}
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

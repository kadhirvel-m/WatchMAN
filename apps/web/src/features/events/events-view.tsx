'use client';
/**
 * /events — event search. A plain-language box ("tray out yesterday after 8 pm", Tamil and Tanglish too) turns into
 * visible, removable filter chips; advanced filters for exact ranges; cursor-paged results (shadow events hidden);
 * plate lookups show gate visits; "Ask the assistant" answers the same question in words.
 */
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { parseAsString, useQueryStates } from 'nuqs';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { Bot, Car, Filter, Search, Sparkles, X } from 'lucide-react';
import { api, post } from '@/lib/api/client';
import { SEVERITIES, type QueryOf } from '@/lib/api/types';
import { useCameras, useNames, useSites } from '@/lib/api/hooks';
import { asRecord, asString } from '@/lib/api/json';
import { SeverityBadge } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { MonError, useRuleNames } from '@/features/monitor-shared/ui';
import { useFmt } from '@/features/monitor-shared/format';
import type { EventRow } from '@/features/monitor-shared/api';
import { TOPICS, parseEventQuery } from './query-parser';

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

const VERIFICATION = ['verified', 'unverified', 'rejected'] as const;
/** datetime-local value (IST wall clock) ↔ ISO */
const toLocalInput = (iso: string) => (iso ? new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 16) : '');
const fromLocalInput = (v: string) => (v ? new Date(`${v}:00+05:30`).toISOString() : '');

type Row = EventRow & { what: string; where: string; plate: string };

export function EventsView() {
  const t = useTranslations('eventSearch');
  const tg = useTranslations('monShared');
  const ts = useTranslations('severity');
  const locale = useLocale();
  const router = useRouter();
  const errMsg = useErrorMessage();
  const names = useNames();
  const rule = useRuleNames();
  const fmt = useFmt();
  const sites = useSites();
  const cams = useCameras();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const [s, setS] = useQueryStates(
    {
      q: parseAsString.withDefault(''),
      text: parseAsString.withDefault(''),
      from: parseAsString.withDefault(''),
      to: parseAsString.withDefault(''),
      sev: parseAsString.withDefault(''),
      site: parseAsString.withDefault(''),
      cam: parseAsString.withDefault(''),
      topic: parseAsString.withDefault(''),
      plate: parseAsString.withDefault(''),
      ver: parseAsString.withDefault(''),
    },
    { history: 'push', clearOnDefault: true },
  );
  const [draft, setDraft] = useState(s.q);
  const [advanced, setAdvanced] = useState(false);
  const camList = useMemo(() => (cams.data ?? []).map((c) => ({ id: c.id ?? '', name: c.name ?? '' })), [cams.data]);

  const runPlain = (text: string) => {
    const p = parseEventQuery(text, now, camList);
    void setS({
      q: text.trim(),
      text: p.text,
      from: p.from !== undefined ? new Date(p.from).toISOString() : '',
      to: p.to !== undefined ? new Date(p.to).toISOString() : '',
      sev: p.severity ?? '',
      cam: p.cameraId ?? '',
      topic: p.topic ?? '',
      plate: p.plate ?? '',
      site: s.site,
      ver: s.ver,
    });
  };

  const query: QueryOf<'/events', 'get'> = useMemo(
    () => ({
      ...(s.from ? { from: s.from } : {}),
      ...(s.to ? { to: s.to } : {}),
      ...(s.sev ? { severity: s.sev } : {}),
      ...(s.site ? { site_id: s.site } : {}),
      ...(s.cam ? { camera_id: s.cam } : {}),
      ...(s.ver ? { verification_status: s.ver } : {}),
    }),
    [s.from, s.to, s.sev, s.site, s.cam, s.ver],
  );
  const list = useInfiniteQuery({
    queryKey: ['events', 'search', query],
    queryFn: ({ pageParam }) => api.events({ ...query, limit: 200, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (p) => p.next_cursor ?? undefined,
  });
  const vehicles = useQuery({
    queryKey: ['vehicles-seen', 'plate', s.plate, s.site, s.from, s.to],
    queryFn: () => api.vehiclesSeen({ plate: s.plate, site_id: s.site || undefined, from: s.from || undefined, to: s.to || undefined, limit: 50 }),
    enabled: Boolean(s.plate),
    select: (p) => p.items,
  });
  const ask = useMutation({
    mutationFn: (text: string) => post('/assistant/query', { body: { text, locale: locale === 'ta' ? 'ta' : 'en' } }),
    onError: (e) => toast.error(errMsg(e)),
  });

  const needle = s.text.trim().toLowerCase();
  const ruleFrag = s.topic ? TOPICS[s.topic]?.rule ?? s.topic : '';
  const rows: Row[] = useMemo(
    () =>
      (list.data?.pages.flatMap((p) => p.items) ?? [])
        .filter((e) => !e.is_shadow)
        .map((e) => ({ ...e, what: e.caption || rule(e.rule_id), where: `${names.camera(e.camera_id)} · ${names.site(e.site_id)}`, plate: asString(asRecord(e.attributes).plate) }))
        .filter((e) => {
          if (ruleFrag && !`${e.rule_id ?? ''} ${e.caption ?? ''}`.toLowerCase().includes(ruleFrag)) return false;
          if (s.plate && e.plate.toUpperCase().replace(/\s/g, '') !== s.plate) return false;
          return !needle || `${e.what} ${e.rule_id ?? ''} ${e.where}`.toLowerCase().includes(needle);
        }),
    [list.data, names, rule, ruleFrag, s.plate, needle],
  );

  const chips: { key: keyof typeof s; label: string }[] = [
    ...(s.from || s.to ? [{ key: 'from' as const, label: t('chips.range', { from: s.from ? fmt.dateTime(s.from) : '…', to: s.to ? fmt.dateTime(s.to) : t('chips.now') }) }] : []),
    ...(s.topic ? [{ key: 'topic' as const, label: t(`topics.${s.topic as 'tray'}`) }] : []),
    ...(s.sev ? [{ key: 'sev' as const, label: ts(s.sev as 'critical') }] : []),
    ...(s.cam ? [{ key: 'cam' as const, label: names.camera(s.cam) }] : []),
    ...(s.site ? [{ key: 'site' as const, label: names.site(s.site) }] : []),
    ...(s.plate ? [{ key: 'plate' as const, label: s.plate }] : []),
    ...(s.ver ? [{ key: 'ver' as const, label: t(`verification.${s.ver as 'verified'}`) }] : []),
    ...(s.text ? [{ key: 'text' as const, label: t('chips.text', { text: s.text }) }] : []),
  ];

  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('started_at', { id: 'when', sortFn: 'datetime', cell: (c) => <span className="whitespace-nowrap tabular-nums">{fmt.dateTime(c.getValue())}</span> }),
      h.accessor('severity', { id: 'severity', cell: (c) => <SeverityBadge severity={c.getValue()} /> }),
      h.accessor('what', {
        id: 'what',
        cell: (c) => (
          <span className="grid min-w-0 gap-0.5">
            <span className="line-clamp-2 font-medium">{c.getValue()}</span>
            {c.row.original.plate ? <Badge size="sm" tone="outline" className="w-fit font-mono">{c.row.original.plate}</Badge> : null}
          </span>
        ),
      }),
      h.accessor('where', { id: 'where', cell: (c) => <span className="line-clamp-2 text-muted-foreground">{c.getValue()}</span> }),
      h.accessor('verification_status', {
        id: 'ver',
        cell: (c) => (c.getValue() ? <Badge size="sm" tone={c.getValue() === 'verified' ? 'success' : c.getValue() === 'rejected' ? 'neutral' : 'warning'}>{t(`verification.${c.getValue() as 'verified'}`)}</Badge> : null),
      }),
      h.accessor('confidence', { id: 'conf', cell: (c) => fmt.pct(c.getValue()) }),
    ],
    [h, fmt, t],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    when: { label: tg('when'), csv: (r) => r.started_at },
    severity: { label: t('cols.severity'), csv: (r) => r.severity },
    what: { label: t('cols.what'), pinned: true },
    where: { label: t('cols.where') },
    ver: { label: t('cols.verification'), csv: (r) => r.verification_status },
    conf: { label: t('cols.confidence'), align: 'end', csv: (r) => r.confidence },
  };

  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <Card className="mb-3">
        <CardContent className="grid gap-3 pt-4">
          <form
            role="search"
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              runPlain(draft);
            }}
          >
            <label htmlFor="ev-q" className="sr-only">{t('ask')}</label>
            <Input id="ev-q" className="min-w-0 flex-1 basis-64" leading={<Sparkles aria-hidden />} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t('placeholder')} maxLength={200} data-testid="event-query" />
            <Button type="submit" data-testid="event-search">
              <Search aria-hidden /> {t('search')}
            </Button>
            <Button type="button" variant="outline" onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced} aria-controls="ev-adv">
              <Filter aria-hidden /> {t('advanced')}
            </Button>
          </form>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>{t('try')}</span>
            {(['ex1', 'ex2', 'ex3'] as const).map((k) => (
              <Button key={k} size="xs" variant="ghost" className="h-auto rounded-full border border-border px-2 py-0.5" onClick={() => { setDraft(t(`examples.${k}`)); runPlain(t(`examples.${k}`)); }}>
                {t(`examples.${k}`)}
              </Button>
            ))}
          </div>
          {chips.length ? (
            <div className="flex flex-wrap items-center gap-1.5" aria-label={t('understood')} role="group" data-testid="query-chips">
              <span className="text-xs font-medium">{t('understood')}</span>
              {chips.map((c) => (
                <Badge key={c.key} tone="brand" className="gap-1 pe-0.5">
                  {c.label}
                  <IconButton size="xs" tooltip={false} label={t('removeChip', { label: c.label })} className="size-4" onClick={() => void setS(c.key === 'from' ? { from: '', to: '' } : { [c.key]: '' })}>
                    <X aria-hidden />
                  </IconButton>
                </Badge>
              ))}
              <Button size="xs" variant="ghost" onClick={() => { setDraft(''); void setS(null); }}>{tg('clearFilters')}</Button>
              {s.q ? (
                <Button size="xs" variant="outline" className="ms-auto" loading={ask.isPending} onClick={() => ask.mutate(s.q)} data-testid="ask-assistant">
                  <Bot aria-hidden /> {t('askAssistant')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {advanced ? <AdvancedFilters key={`${s.from}${s.to}${s.sev}${s.site}${s.plate}`} values={s} sites={sites.data ?? []} onApply={(v) => void setS(v)} /> : null}
          {ask.data ? (
            <div role="status" className="rounded-lg border border-brand-line bg-accent p-3 text-[13px]" data-testid="assistant-answer">
              <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-primary"><Bot className="size-3.5" aria-hidden /> {t('assistantSays')}</p>
              <p className="whitespace-pre-line">{ask.data.answer}</p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {s.plate ? (
        <Card className="mb-3" aria-label={t('gateVisits')}>
          <CardContent className="pt-4">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Car className="size-4" aria-hidden /> {t('gateVisits')}</h2>
            {vehicles.isPending ? <p className="text-xs text-muted-foreground">{tg('refresh')}…</p> : !vehicles.data?.length ? (
              <p className="text-sm text-muted-foreground">{t('noVisits')}</p>
            ) : (
              <ul className="grid gap-1 text-sm" data-testid="vehicle-visits">
                {vehicles.data.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center gap-2">
                    <Badge className="font-mono">{v.plate}</Badge>
                    <button type="button" className="text-start hover:underline" onClick={() => router.push(`/vehicles/${v.id}`)}>
                      {t('entered')} <Time value={v.entry_at ?? null} />
                    </button>
                    <span className="text-muted-foreground">{v.exit_at ? <>{t('exited')} <Time value={v.exit_at} /></> : t('onSite')}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      ) : null}

      {list.error && !list.data ? (
        <Card><MonError error={list.error} onRetry={() => void list.refetch()} /></Card>
      ) : (
        <>
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.id ?? ''}
            label={t('results')}
            loading={list.isPending}
            urlKey="ev"
            csvName="events"
            defaultSort="-when"
            emptyTitle={t('empty')}
            emptyDescription={t('emptyHint')}
            onRowClick={(r) => router.push(`/events/${r.id}`)}
          />
          {list.hasNextPage ? (
            <div className="mt-3 flex justify-center">
              <Button variant="outline" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>{t('older')}</Button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}

function AdvancedFilters({ values, sites, onApply }: { values: { from: string; to: string; sev: string; site: string; plate: string; ver: string }; sites: { id?: string | null; name?: string | null }[]; onApply: (v: Record<string, string>) => void }) {
  const t = useTranslations('eventSearch');
  const ts = useTranslations('severity');
  const tg = useTranslations('monShared');
  const form = useForm<FormValues>({
    resolver: zodResolver(eventSearchSchema),
    defaultValues: { q: '', plate: values.plate, from: toLocalInput(values.from), to: toLocalInput(values.to), severity: values.sev || 'all', site_id: values.site },
  });
  const [ver, setVer] = useState(values.ver);
  const e = form.formState.errors;
  return (
    <form
      id="ev-adv"
      noValidate
      className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 lg:grid-cols-3"
      onSubmit={form.handleSubmit((v) => onApply({ from: fromLocalInput(v.from), to: fromLocalInput(v.to), sev: v.severity === 'all' ? '' : v.severity, site: v.site_id, plate: v.plate.toUpperCase().replace(/\s/g, ''), ver }))}
    >
      <Field label={tg('from')}>{(p) => <Input {...p} type="datetime-local" {...form.register('from')} />}</Field>
      <Field label={tg('to')} error={e.to ? t('errors.range') : undefined}>{(p) => <Input {...p} type="datetime-local" {...form.register('to')} />}</Field>
      <Field label={t('plate')} error={e.plate ? t('errors.plate') : undefined}>{(p) => <Input {...p} {...form.register('plate')} placeholder="TN37CK4521" autoCapitalize="characters" />}</Field>
      <Field label={t('cols.severity')}>
        {(p) => (
          <select id={p.id} className="h-9 rounded-md border border-input bg-surface px-2 text-sm" {...form.register('severity')}>
            <option value="all">{tg('any')}</option>
            {SEVERITIES.map((x) => <option key={x} value={x}>{ts(x)}</option>)}
          </select>
        )}
      </Field>
      <Field label={tg('site')}>
        {(p) => (
          <select id={p.id} className="h-9 rounded-md border border-input bg-surface px-2 text-sm" {...form.register('site_id')}>
            <option value="">{tg('allSites')}</option>
            {sites.map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
          </select>
        )}
      </Field>
      <Field label={t('cols.verification')}>
        {(p) => <Select id={p.id} label={t('cols.verification')} value={ver || 'any'} onValueChange={(v) => setVer(v === 'any' ? '' : v)} options={[{ value: 'any', label: tg('any') }, ...VERIFICATION.map((v) => ({ value: v, label: t(`verification.${v}`) }))]} />}
      </Field>
      <div className="flex justify-end gap-2 sm:col-span-2 lg:col-span-3">
        <Button type="submit">{t('apply')}</Button>
      </div>
    </form>
  );
}

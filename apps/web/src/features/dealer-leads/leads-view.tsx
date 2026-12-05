'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { CalendarClock, Columns3, Download, LayoutList, Plus, Search, Table2, Target, Trash2, Trophy, WalletCards } from 'lucide-react';
import { DEALER_LEAD_STATUSES, type DealerLead, type DealerLeadStatus } from '@/lib/api/types';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { buttonVariants } from '@/components/ds/button';
import { DataGrid, gridColumnHelper } from '@/components/ds/data-grid';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Sheet, SheetContent } from '@/components/ds/sheet';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { downloadCsv } from '@/lib/csv';
import { cn, formatPaise } from '@/lib/utils';
import { SheetBody, maskPhone } from '@/features/dealer-shared/components';
import { LEAD_STAGES, LEAD_TONE, followUpState, isOpenLead, leadStatus, pipelineValuePaise, winRate } from '@/features/dealer-shared/model';
import { useLeads, useOnline } from '@/features/dealer-shared/queries';
import { useStoredRaw, writeStored } from '@/features/dealer-shared/storage';
import { LeadForm, leadBody } from './lead-form';
import { useCreateLead, useDeleteLead, useUpdateLead } from './lead-mutations';

type View = 'list' | 'board' | 'table';
type Due = 'all' | 'overdue' | 'today';
type Sort = 'newest' | 'followUp' | 'cameras' | 'name';
const VIEW_KEY = 'wm.dealer.leads.view';

const selectCls =
  'h-8 rounded-md border border-border bg-inset px-2 text-xs text-foreground outline-none hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50';

export function DealerLeads() {
  const t = useTranslations('leads');
  const td = useTranslations('dealer');
  const f = useFormatter();
  const locale = useLocale();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const { can } = useMe();
  const online = useOnline();
  const writable = can('dealer:onboard') && online;
  const q = useLeads();
  const storedView = useStoredRaw(VIEW_KEY);
  const [chosenView, setView] = useState<View | null>(null);
  const view: View = chosenView ?? (storedView === 'board' || storedView === 'table' ? storedView : 'list');
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const [stage, setStage] = useState<DealerLeadStatus | 'all' | 'open'>('all');
  const [due, setDue] = useState<Due>('all');
  const [sort, setSort] = useState<Sort>('newest');
  const pickView = (v: View) => {
    setView(v);
    writeStored(VIEW_KEY, v);
  };
  const create = useCreateLead(() => setAdding(false));

  const all = useMemo(() => q.data ?? [], [q.data]);
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    const xs = all.filter(
      (l) =>
        (!s || [l.business_name, l.contact_name, l.city, l.email].some((v) => v?.toLowerCase().includes(s))) &&
        (stage === 'all' || (stage === 'open' ? isOpenLead(l) : leadStatus(l) === stage)) &&
        (due === 'all' || followUpState(l, now) === due),
    );
    const by: Record<Sort, (a: DealerLead, b: DealerLead) => number> = {
      newest: (a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''),
      followUp: (a, b) => (a.next_follow_up_at ?? '9').localeCompare(b.next_follow_up_at ?? '9'),
      cameras: (a, b) => (b.est_cameras ?? 0) - (a.est_cameras ?? 0),
      name: (a, b) => (a.business_name ?? '').localeCompare(b.business_name ?? ''),
    };
    return [...xs].sort(by[sort]);
  }, [all, search, stage, due, sort, now]);
  const filtered = search !== '' || stage !== 'all' || due !== 'all';
  const overdue = all.filter((l) => followUpState(l, now) === 'overdue').length;
  const rate = winRate(all);

  const exportCsv = () =>
    downloadCsv(
      `leads-${new Date(now).toISOString().slice(0, 10)}.csv`,
      [[td('business'), td('contactName'), td('city'), td('estCameras'), td('status'), td('leadSource'), t('followUp'), td('since')], ...shown.map((l) => [l.business_name ?? '', l.contact_name ?? '', l.city ?? '', l.est_cameras ?? '', td(`leadStatuses.${leadStatus(l)}`), td(`leadSources.${l.source ?? 'other'}`), l.next_follow_up_at ?? '', l.created_at ?? ''])],
    );

  return (
    <>
      <PageHeader
        title={td('leadsTitle')}
        description={td('leadsSubtitle')}
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={exportCsv} disabled={!shown.length}><Download aria-hidden /> {t('csv')}</Button>
            <Link href="/dealer/leads/new" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>{t('fullForm')}</Link>
            <Button size="sm" onClick={() => setAdding(true)} aria-expanded={adding} data-testid="lead-add" disabled={!writable} title={!online ? t('offlineWrite') : undefined}>
              <Plus aria-hidden /> {td('addLead')}
            </Button>
          </>
        }
      />

      <section aria-label={t('kpis')} className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat className="overflow-hidden" label={td('openLeads')} value={f.number(all.filter(isOpenLead).length)} icon={<Target />} loading={q.isPending} hint={t('camerasInPipeline', { count: all.filter(isOpenLead).reduce((s, l) => s + (l.est_cameras ?? 0), 0) })} />
        <Stat className="overflow-hidden" label={t('pipelineValue')} value={formatPaise(pipelineValuePaise(all), locale)} icon={<WalletCards />} loading={q.isPending} hint={t('pipelineValueHint')} />
        <Stat className="overflow-hidden" label={t('overdue')} value={f.number(overdue)} icon={<CalendarClock />} loading={q.isPending} emphasis={overdue ? 'danger' : undefined} hint={overdue ? <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => { setDue('overdue'); setStage('all'); }}>{t('showOverdue')}</button> : t('noneOverdue')} />
        <Stat className="overflow-hidden" label={t('winRate')} value={rate === null ? '—' : f.number(rate, { style: 'percent' })} icon={<Trophy />} loading={q.isPending} hint={t('winRateHint', { won: all.filter((l) => leadStatus(l) === 'won').length, lost: all.filter((l) => leadStatus(l) === 'lost').length })} />
      </section>

      <div className="mb-3 flex flex-wrap items-center gap-2" role="search" aria-label={t('filters')}>
        <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('searchPlaceholder')} aria-label={t('searchLabel')} leading={<Search />} className="h-8" />
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={t('stageFilter')} className={selectCls} value={stage} onChange={(e) => setStage(e.target.value as typeof stage)}>
            <option value="all">{td('allStatuses')}</option>
            <option value="open">{t('openOnly')}</option>
            {DEALER_LEAD_STATUSES.map((s) => <option key={s} value={s}>{td(`leadStatuses.${s}`)}</option>)}
          </select>
          <select aria-label={t('dueFilter')} className={selectCls} value={due} onChange={(e) => setDue(e.target.value as Due)}>
            <option value="all">{t('dueAll')}</option>
            <option value="overdue">{t('dueOverdue')}</option>
            <option value="today">{t('dueToday')}</option>
          </select>
          <select aria-label={t('sortBy')} className={selectCls} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            {(['newest', 'followUp', 'cameras', 'name'] as const).map((s) => <option key={s} value={s}>{t(`sort.${s}`)}</option>)}
          </select>
          {filtered ? <Button variant="ghost" size="xs" onClick={() => { setSearch(''); setStage('all'); setDue('all'); }}>{t('clearFilters')}</Button> : null}
        </div>
        <SegmentedControl
          className="ms-auto"
          label={t('viewLabel')}
          value={view}
          onValueChange={pickView}
          options={[
            { value: 'list', label: t('views.list'), icon: <LayoutList /> },
            { value: 'board', label: t('views.board'), icon: <Columns3 /> },
            { value: 'table', label: t('views.table'), icon: <Table2 /> },
          ]}
        />
      </div>
      {!online ? <p role="status" className="mb-3 rounded-md border border-border-strong bg-surface-3 px-3 py-2 text-xs">{t('offlineWrite')}</p> : null}

      {q.isPending ? (
        <LoadingRegion className="grid gap-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</LoadingRegion>
      ) : q.error && !q.data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : all.length === 0 ? (
        <EmptyState icon={<Target />} title={td('noLeads')} description={td('noLeadsHint')} action={writable ? <Button size="sm" onClick={() => setAdding(true)}><Plus aria-hidden /> {td('addLead')}</Button> : undefined} />
      ) : shown.length === 0 ? (
        <EmptyState icon={<Search />} title={t('noMatch')} description={t('noMatchHint')} action={<Button size="sm" variant="secondary" onClick={() => { setSearch(''); setStage('all'); setDue('all'); }}>{t('clearFilters')}</Button>} />
      ) : view === 'board' ? (
        <Board leads={shown} now={now} writable={writable} />
      ) : view === 'table' ? (
        <LeadTable leads={shown} writable={writable} />
      ) : (
        <ul className="grid gap-2" aria-label={td('leadsTitle')} data-testid="lead-list">
          {shown.map((l) => <LeadRow key={l.id} lead={l} now={now} writable={writable} />)}
        </ul>
      )}
      {q.isFetching && q.data ? <p className="sr-only" role="status">{t('refreshing')}</p> : null}

      <Sheet open={adding} onOpenChange={setAdding}>
        <SheetContent title={t('quickAdd')} description={t('quickAddHint')}>
          <SheetBody><LeadForm compact existing={all} submitLabel={td('addLead')} pending={create.isPending} onSubmit={(v) => create.mutate(leadBody(v))} /></SheetBody>
        </SheetContent>
      </Sheet>
    </>
  );
}

function StageSelect({ lead, writable, className }: { lead: DealerLead; writable: boolean; className?: string }) {
  const td = useTranslations('dealer');
  const update = useUpdateLead();
  const status = leadStatus(lead);
  if (status === 'lost' || status === 'won') return <Badge tone={LEAD_TONE[status]}>{td(`leadStatuses.${status}`)}</Badge>;
  return (
    <select
      aria-label={td('leadStatusFor', { name: lead.business_name ?? '' })}
      value={status}
      disabled={!writable || update.isPending}
      className={cn(selectCls, 'w-48', className)}
      onChange={(e) => update.mutate({ id: lead.id ?? '', body: { status: e.target.value as DealerLeadStatus }, prev: { status } })}
    >
      {DEALER_LEAD_STATUSES.filter((s) => s !== 'lost').map((s) => <option key={s} value={s}>{td(`leadStatuses.${s}`)}</option>)}
    </select>
  );
}

function FollowUp({ lead, now }: { lead: DealerLead; now: number }) {
  const t = useTranslations('leads');
  const s = followUpState(lead, now);
  if (s === 'none') return <span className="text-xs text-faint">{t('noFollowUp')}</span>;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs', s === 'overdue' ? 'font-medium text-destructive' : s === 'today' ? 'text-warning' : 'text-muted-foreground')}>
      <CalendarClock className="size-3.5" aria-hidden />
      <span className="sr-only">{t(`due.${s}`)}:</span>
      <Time value={lead.next_follow_up_at} mode="relative" />
    </span>
  );
}

function LeadActions({ lead, writable }: { lead: DealerLead; writable: boolean }) {
  const t = useTranslations('leads');
  const td = useTranslations('dealer');
  const tc = useTranslations('common');
  const update = useUpdateLead();
  const remove = useDeleteLead();
  const status = leadStatus(lead);
  if (!writable) return null;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {status !== 'lost' && status !== 'won' ? (
        <ConfirmDialog
          trigger={<Button size="xs" variant="ghost">{td('markLost')}</Button>}
          title={td('markLostTitle', { name: lead.business_name ?? '' })}
          description={td('markLostHint')}
          confirmLabel={td('markLost')}
          requireReason
          onConfirm={({ reason }) => update.mutateAsync({ id: lead.id ?? '', body: { status: 'lost', lost_reason: reason }, prev: { status } })}
        />
      ) : null}
      <ConfirmDialog
        trigger={<IconButton size="xs" variant="ghost" label={td('deleteLead', { name: lead.business_name ?? '' })}><Trash2 /></IconButton>}
        title={td('deleteLead', { name: lead.business_name ?? '' })}
        description={t('deleteHint')}
        confirmLabel={tc('delete')}
        destructive
        onConfirm={() => remove.mutateAsync(lead)}
      />
    </div>
  );
}

function LeadRow({ lead, now, writable }: { lead: DealerLead; now: number; writable: boolean }) {
  const t = useTranslations('leads');
  const td = useTranslations('dealer');
  const status = leadStatus(lead);
  const contact = [lead.contact_name, maskPhone(lead.phone_e164), lead.email].filter(Boolean).join(' · ');
  return (
    <li data-testid="lead-row" className={cn('grid gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 shadow-card sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_auto] sm:items-center lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,24rem)]', followUpState(lead, now) === 'overdue' && 'border-s-2 border-s-destructive')}>
      <div className="grid min-w-0 gap-0.5">
        <Link href={`/dealer/leads/${lead.id}`} className="truncate rounded-sm text-[13px] font-medium outline-none hover:text-primary focus-visible:outline-2 focus-visible:outline-ring">{lead.business_name}</Link>
        <span className="truncate text-xs text-muted-foreground">{contact || '—'}</span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{lead.city ?? '—'}</span>
        <span className="tabular">{t('cameras', { count: lead.est_cameras ?? 0 })}</span>
        <span>{td(`leadSources.${lead.source ?? 'other'}`)}</span>
        <FollowUp lead={lead} now={now} />
        {status === 'lost' && lead.lost_reason ? <span className="w-full truncate text-faint">{t('lostBecause', { reason: lead.lost_reason })}</span> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        <StageSelect lead={lead} writable={writable} />
        <LeadActions lead={lead} writable={writable} />
      </div>
    </li>
  );
}

function Board({ leads, now, writable }: { leads: DealerLead[]; now: number; writable: boolean }) {
  const t = useTranslations('leads');
  const td = useTranslations('dealer');
  return (
    <div className="scrollbar-thin -mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0" data-testid="lead-board">
      <div className="grid min-w-[1080px] grid-cols-6 gap-3">
        {LEAD_STAGES.map((s) => {
          const xs = leads.filter((l) => leadStatus(l) === s);
          return (
            <section key={s} aria-label={td(`leadStatuses.${s}`)} className="flex min-h-48 flex-col rounded-xl border border-border bg-surface-2/50 p-2">
              <header className="mb-2 flex items-center justify-between gap-2 px-1">
                <Badge tone={LEAD_TONE[s]} size="sm">{td(`leadStatuses.${s}`)}</Badge>
                <span className="tabular text-xs text-faint">{xs.length} · {t('cameras', { count: xs.reduce((a, l) => a + (l.est_cameras ?? 0), 0) })}</span>
              </header>
              <ul className="grid gap-2">
                {xs.map((l) => (
                  <li key={l.id} data-testid="lead-card" className="grid gap-2 rounded-lg border border-border bg-surface p-2.5 shadow-card">
                    <Link href={`/dealer/leads/${l.id}`} className="line-clamp-2 rounded-sm text-[13px] font-medium outline-none hover:text-primary focus-visible:outline-2 focus-visible:outline-ring">{l.business_name}</Link>
                    <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground"><span>{l.city ?? '—'}</span><span className="tabular">{t('cameras', { count: l.est_cameras ?? 0 })}</span></p>
                    <FollowUp lead={l} now={now} />
                    {s !== 'won' && s !== 'lost' ? <StageSelect lead={l} writable={writable} className="w-full" /> : null}
                  </li>
                ))}
                {xs.length === 0 ? <li className="rounded-lg border border-dashed border-border px-2 py-6 text-center text-xs text-faint">{t('emptyStage')}</li> : null}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

const col = gridColumnHelper<DealerLead>();

function LeadTable({ leads, writable }: { leads: DealerLead[]; writable: boolean }) {
  const t = useTranslations('leads');
  const td = useTranslations('dealer');
  const update = useUpdateLead();
  const columns = useMemo(
    () => [
      col.accessor((l) => l.business_name ?? '', { id: 'business', cell: (c) => <Link className="font-medium hover:text-primary" href={`/dealer/leads/${c.row.original.id}`}>{c.getValue()}</Link> }),
      col.accessor((l) => l.city ?? '', { id: 'city' }),
      col.accessor((l) => leadStatus(l), { id: 'status', filterFn: 'inSet', cell: (c) => <Badge tone={LEAD_TONE[c.getValue() as DealerLeadStatus]} size="sm">{td(`leadStatuses.${c.getValue()}`)}</Badge> }),
      col.accessor((l) => l.source ?? 'other', { id: 'source', filterFn: 'inSet', cell: (c) => td(`leadSources.${c.getValue()}`) }),
      col.accessor((l) => l.est_cameras ?? 0, { id: 'cameras', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
      col.accessor((l) => l.next_follow_up_at ?? '', { id: 'followUp', cell: (c) => <Time value={c.getValue() || null} mode="relative" /> }),
      col.accessor((l) => l.created_at ?? '', { id: 'created', cell: (c) => <Time value={c.getValue() || null} mode="date" /> }),
    ],
    [td],
  );
  return (
    <DataGrid
      data={leads}
      columns={columns}
      getRowId={(l) => l.id ?? ''}
      label={td('leadsTitle')}
      urlKey="leads"
      csvName="leads"
      defaultSort="-created"
      info={{
        business: { label: td('business'), pinned: true },
        city: { label: td('city') },
        status: { label: td('status'), csv: (l) => td(`leadStatuses.${leadStatus(l)}`) },
        source: { label: td('leadSource') },
        cameras: { label: td('estCameras'), align: 'end' },
        followUp: { label: t('followUp') },
        created: { label: td('since') },
      }}
      facets={[
        { columnId: 'status', label: td('status'), options: DEALER_LEAD_STATUSES.map((s) => ({ value: s, label: td(`leadStatuses.${s}`) })) },
        { columnId: 'source', label: td('leadSource'), options: ['referral', 'walk_in', 'website', 'event', 'cold_call', 'other'].map((s) => ({ value: s, label: td(`leadSources.${s}`) })) },
      ]}
      bulkActions={
        writable
          ? (rows, clear) => (
              <>
                {(['contacted', 'qualified', 'proposal'] as const).map((s) => (
                  <Button
                    key={s}
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      for (const l of rows.filter((r) => r.status !== 'won' && r.status !== 'lost')) update.mutate({ id: l.id ?? '', body: { status: s }, silent: true });
                      clear();
                    }}
                  >
                    {t('moveTo', { stage: td(`leadStatuses.${s}`) })}
                  </Button>
                ))}
              </>
            )
          : undefined
      }
    />
  );
}

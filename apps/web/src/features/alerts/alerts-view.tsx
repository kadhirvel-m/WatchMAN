'use client';
/**
 * Alert inbox & triage (/alerts): a split view (list + preview pane) or a DataGrid table, with
 *  - filters in the URL (status / severity / site / camera / rule / verification / text) and saved views,
 *  - one-key triage (j/k move, a OK-seen, f false alarm, r real issue, x select, Enter open, / search),
 *  - bulk OK-seen / false alarm with a single Undo toast,
 *  - realtime refresh that keeps scroll + selection (new rows are marked "New"),
 *  - storm summary (collapsed_count) and the unverified prefix,
 *  - incident threads (BL-06) and "not a threat here" suppression proposals (BL-05).
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useInfiniteQuery, useQuery, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { parseAsString, parseAsStringLiteral, useQueryStates } from 'nuqs';
import { useLocale, useTranslations } from 'next-intl';
import { Check, ExternalLink, FolderPlus, Keyboard, Layers, LayoutList, Rows3, Search, ShieldOff, Siren, ThumbsDown, X } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useCameras, useNames, useSites } from '@/lib/api/hooks';
import type { Alert, AlertStatus, Page } from '@/lib/api/types';
import { cn, localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Checkbox } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Dialog, DialogContent, DialogHeader } from '@/components/ds/dialog';
import { Input } from '@/components/ds/input';
import { Kbd } from '@/components/ds/kbd';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, Skeleton } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { AlertStatusBadge } from '@/components/wm/alert-card';
import { SEVERITY_META, SEVERITY_ORDER, asSeverity } from '@/components/wm/severity';
import { ListSkeleton, MonError, gateHint, useRuleNames, useWriteGate } from '@/features/monitor-shared/ui';
import { SavedViews } from '@/features/monitor-shared/saved-views';
import { useUndoable } from '@/features/monitor-shared/use-undoable';
import { safeMediaUrl } from '@/features/monitor-shared/format';
import { useAlertAction, ACTION_STATUS } from './use-alert-action';
import { SuppressionDialog } from './suppression-dialog';
import { ThreadsPanel } from './threads-panel';

const STATUS_FILTERS = ['open', 'acknowledged', 'escalated', 'real_incident', 'false_alarm', 'resolved', 'all'] as const;
const VERIFY = ['any', 'verified', 'unverified'] as const;
const VIEWS = ['split', 'table', 'threads'] as const;

type CachedList = Page<Alert> | InfiniteData<Page<Alert>, string>;

function patchAlerts(qc: QueryClient, ids: readonly string[], status: AlertStatus) {
  const set = new Set(ids);
  const patch = (p: Page<Alert>): Page<Alert> => ({ ...p, items: p.items.map((a) => (set.has(a.id ?? '') ? { ...a, status } : a)) });
  qc.getQueriesData<CachedList>({ queryKey: ['alerts'] }).forEach(([key, data]) => {
    if (!data) return;
    if ('pages' in data) qc.setQueryData<InfiniteData<Page<Alert>, string>>(key, { ...data, pages: data.pages.map(patch) });
    else if ('items' in data) qc.setQueryData<Page<Alert>>(key, patch(data));
  });
}

export function AlertsView({ undoMs }: { undoMs?: number } = {}) {
  const t = useTranslations('alerts');
  const ti = useTranslations('alertInbox');
  const ts = useTranslations('severity');
  const tst = useTranslations('alertStatus');
  const locale = useLocale();
  const router = useRouter();
  const { can } = useMe();
  const gate = useWriteGate('alerts:ack');
  const tg = useTranslations('monShared');
  const canAck = can('alerts:ack');
  const canResolve = can('alerts:ack') && can('rules:write');
  const sites = useSites();
  const cams = useCameras();
  const names = useNames();
  const ruleName = useRuleNames();

  const [f, setF] = useQueryStates(
    {
      status: parseAsStringLiteral(STATUS_FILTERS).withDefault('open'),
      sev: parseAsString.withDefault(''),
      site: parseAsString.withDefault(''),
      cam: parseAsString.withDefault(''),
      rule: parseAsString.withDefault(''),
      ver: parseAsStringLiteral(VERIFY).withDefault('any'),
      q: parseAsString.withDefault(''),
      view: parseAsStringLiteral(VIEWS).withDefault('split'),
    },
    { history: 'replace', clearOnDefault: true },
  );
  const q = useDeferredValue(f.q);

  const list = useInfiniteQuery({
    queryKey: ['alerts', 'inbox', { status: f.status, severity: f.sev, site: f.site, cam: f.cam, rule: f.rule }],
    queryFn: ({ pageParam }) =>
      api.alerts({
        ...(f.status !== 'all' ? { status: f.status } : {}),
        ...(f.sev ? { severity: f.sev } : {}),
        ...(f.site ? { site_id: f.site } : {}),
        ...(f.cam ? { camera_id: f.cam } : {}),
        ...(f.rule ? { rule_id: f.rule } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
        limit: 50,
      }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: 15_000,
  });

  // realtime: remember which ids we have shown so a refresh can mark the new ones without moving the selection
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const all = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  useEffect(() => {
    if (!list.data) return;
    const ids = all.map((a) => a.id ?? '');
    if (seen.current === null) seen.current = new Set(ids);
    else {
      const added = ids.filter((i) => !seen.current!.has(i));
      if (added.length) {
        added.forEach((i) => seen.current!.add(i));
        setFresh((s) => new Set([...s, ...added]));
      }
    }
  }, [list.data, all]);

  const needle = (q ?? '').trim().toLowerCase();
  const items = useMemo(
    () =>
      all.filter((a) => {
        if (f.status !== 'all' && a.status !== f.status) return false; // optimistic changes leave the inbox at once
        if (f.ver === 'unverified' && !a.unverified) return false;
        if (f.ver === 'verified' && a.unverified) return false;
        if (!needle) return true;
        return `${localized(a.title, 'en')} ${localized(a.title, 'ta')} ${names.camera(a.camera_id)} ${names.site(a.site_id)} ${ruleName(a.rule_id)}`.toLowerCase().includes(needle);
      }),
    [all, f.status, f.ver, needle, names, ruleName],
  );

  const [selected, setSelected] = useState<string | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [help, setHelp] = useState(false);
  const [suppressFor, setSuppressFor] = useState<Alert | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const action = useAlertAction(undoMs !== undefined ? { undoMs } : {});

  // keep a valid selection: first row by default, next row when the selected one leaves the inbox
  const lastIndex = useRef(0);
  useEffect(() => {
    if (!items.length) return;
    const idx = items.findIndex((a) => a.id === selected);
    if (idx >= 0) lastIndex.current = idx;
    else setSelected(items[Math.min(lastIndex.current, items.length - 1)]?.id ?? null);
  }, [items, selected]);
  const current = items.find((a) => a.id === selected) ?? null;

  const respond = useCallback(
    (a: Alert, act: 'ack' | 'false_alarm' | 'real_incident') => {
      if (!gate.allowed || a.status !== 'open') return;
      void action.run({ id: a.id ?? '', action: act });
      if (act === 'false_alarm' && can('rules:write') && a.camera_id && a.rule_id) setSuppressFor(a);
    },
    [action, gate.allowed, can],
  );

  const bulk = useUndoable<{ ids: string[]; act: 'ack' | 'false_alarm' }>({
    keys: () => [['alerts']],
    apply: (qc, { ids, act }) => patchAlerts(qc, ids, ACTION_STATUS[act]),
    commit: async ({ ids, act }) => {
      for (const id of ids) await api.ackAlert(id, act);
    },
    invalidate: () => [['alerts'], ['dashboard'], ['alert-history']],
    ...(undoMs !== undefined ? { undoMs } : {}),
  });
  const runBulk = (act: 'ack' | 'false_alarm', ids: string[]) => {
    const open = ids.filter((id) => all.find((a) => a.id === id)?.status === 'open');
    if (!open.length) return;
    void bulk.run({ ids: open, act }, ti(act === 'ack' ? 'bulkAcked' : 'bulkFalse', { count: open.length }));
    setChecked(new Set());
  };

  // keyboard triage
  useEffect(() => {
    if (f.view === 'threads') return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (e.metaKey || e.ctrlKey || e.altKey || el?.closest('input, textarea, select, [role="dialog"], [role="listbox"], [contenteditable="true"]')) return;
      const idx = items.findIndex((a) => a.id === selected);
      const move = (d: number) => {
        const next = items[Math.max(0, Math.min(items.length - 1, idx + d))];
        if (next) {
          setSelected(next.id ?? null);
          document.getElementById(`alert-${next.id}`)?.scrollIntoView({ block: 'nearest' });
        }
      };
      if (e.key === 'j' || e.key === 'ArrowDown') move(1);
      else if (e.key === 'k' || e.key === 'ArrowUp') move(-1);
      else if (e.key === '/') searchRef.current?.focus();
      else if (e.key === '?') setHelp(true);
      else if (!current) return;
      else if (e.key === 'a' && canAck) respond(current, 'ack');
      else if (e.key === 'f' && canAck) respond(current, 'false_alarm');
      else if (e.key === 'r' && canAck) respond(current, 'real_incident');
      else if (e.key === 'x') setChecked((s) => toggle(s, current.id ?? ''));
      else if (e.key === 'Enter') router.push(`/alerts/${current.id}`);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, selected, current, canAck, respond, router, f.view]);

  const siteOpts = [{ value: 'all', label: tg('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))];
  const camOpts = [{ value: 'all', label: tg('allCameras') }, ...(cams.data ?? []).filter((c) => !f.site || c.site_id === f.site).map((c) => ({ value: c.id ?? '', label: c.name ?? '' }))];
  const ruleIds = useMemo(() => [...new Set(all.map((a) => a.rule_id).filter((r): r is string => Boolean(r)))], [all]);
  const filtersOn = Boolean(f.sev || f.site || f.cam || f.rule || f.ver !== 'any' || f.q || f.status !== 'open');
  const storm = items.reduce((n, a) => n + (a.collapsed_count ?? 0), 0);

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              value={f.view}
              onValueChange={(v) => void setF({ view: v })}
              label={ti('layout')}
              size="sm"
              options={[
                { value: 'split', label: ti('views.split'), icon: <LayoutList /> },
                { value: 'table', label: ti('views.table'), icon: <Rows3 /> },
                { value: 'threads', label: ti('views.threads'), icon: <Layers /> },
              ]}
            />
            <SavedViews scope="alerts" presets={[{ name: ti('presets.critical'), query: 'sev=critical' }, { name: ti('presets.unverified'), query: 'ver=unverified' }, { name: ti('presets.falseAlarms'), query: 'status=false_alarm' }]} />
            <IconButton label={ti('shortcuts')} variant="ghost" size="sm" onClick={() => setHelp(true)} shortcut="?">
              <Keyboard />
            </IconButton>
          </div>
        }
      />

      {f.view === 'threads' ? (
        <ThreadsPanel siteId={f.site || undefined} />
      ) : (
        <>
          <div role="search" aria-label={ti('filters')} className="mb-3 grid gap-2 rounded-xl border border-border bg-surface p-3 sm:grid-cols-2 lg:grid-cols-[minmax(12rem,2fr)_repeat(3,minmax(8rem,1fr))] xl:grid-cols-[minmax(12rem,2fr)_repeat(6,minmax(7rem,1fr))]">
            <Input ref={searchRef} aria-label={ti('search')} placeholder={t('searchPlaceholder')} leading={<Search />} value={f.q} onChange={(e) => void setF({ q: e.target.value })} />
            <Select label={t('severity')} value={f.sev || 'all'} onValueChange={(v) => void setF({ sev: v === 'all' ? '' : v })} options={[{ value: 'all', label: t('allSeverities') }, ...[...SEVERITY_ORDER].map((s) => ({ value: s, label: ts(s) }))]} />
            <Select label={ti('status')} value={f.status} onValueChange={(v) => void setF({ status: v })} options={STATUS_FILTERS.map((s) => ({ value: s, label: s === 'all' ? t('allStatuses') : tst(s) }))} />
            <Select label={t('site')} value={f.site || 'all'} onValueChange={(v) => void setF({ site: v === 'all' ? '' : v, cam: '' })} options={siteOpts} />
            <Select label={tg('camera')} value={f.cam || 'all'} onValueChange={(v) => void setF({ cam: v === 'all' ? '' : v })} options={camOpts} />
            <Select label={t('rule')} value={f.rule || 'all'} onValueChange={(v) => void setF({ rule: v === 'all' ? '' : v })} options={[{ value: 'all', label: ti('allRules') }, ...ruleIds.map((r) => ({ value: r, label: ruleName(r) }))]} />
            <Select label={t('verification')} value={f.ver} onValueChange={(v) => void setF({ ver: v })} options={VERIFY.map((v) => ({ value: v, label: ti(`verify.${v}`) }))} />
          </div>
          <div className="mb-3 flex min-h-8 flex-wrap items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
            <span data-testid="alert-count">{ti('count', { count: items.length })}</span>
            {storm ? <Badge tone="warning" size="sm">{ti('storm', { count: storm })}</Badge> : null}
            {filtersOn ? (
              <Button variant="link" size="xs" onClick={() => void setF({ status: null, sev: null, site: null, cam: null, rule: null, ver: null, q: null })}>
                {tg('clearFilters')}
              </Button>
            ) : null}
            {checked.size ? (
              <div className="ms-auto flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-2 px-2 py-1" role="toolbar" aria-label={ti('bulkBar')} data-testid="bulk-bar">
                <span className="font-medium text-foreground">{ti('selected', { count: checked.size })}</span>
                <Button size="xs" disabled={!gate.allowed || !canAck} title={gateHint(tg, gate.reason)} onClick={() => runBulk('ack', [...checked])}>
                  <Check aria-hidden /> {t('actions.ack')}
                </Button>
                <Button size="xs" variant="outline" disabled={!gate.allowed || !canAck} title={gateHint(tg, gate.reason)} onClick={() => runBulk('false_alarm', [...checked])}>
                  <ThumbsDown aria-hidden /> {t('actions.false_alarm')}
                </Button>
                <IconButton label={tg('clear')} size="xs" variant="ghost" onClick={() => setChecked(new Set())}>
                  <X />
                </IconButton>
              </div>
            ) : null}
          </div>

          {list.isPending ? (
            <ListSkeleton rows={6} header={false} />
          ) : list.error && !list.data ? (
            <Card>
              <MonError error={list.error} onRetry={() => void list.refetch()} />
            </Card>
          ) : f.view === 'table' ? (
            <AlertTable items={items} canAck={canAck && gate.allowed} onBulk={runBulk} />
          ) : items.length === 0 ? (
            <Card>
              <EmptyState icon={<Check />} title={f.status === 'open' && !filtersOn ? ti('inboxZero') : t('empty')} description={f.status === 'open' && !filtersOn ? ti('inboxZeroHint') : t('emptyHint')} />
            </Card>
          ) : (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] xl:grid-cols-[minmax(0,1fr)_minmax(22rem,30rem)]">
              <ul className="grid content-start gap-2" aria-label={t('title')} data-testid="alert-list">
                {items.map((a) => {
                  const sev = asSeverity(a.severity);
                  const title = localized(a.title, locale);
                  const active = a.id === selected;
                  return (
                    <li
                      key={a.id}
                      id={`alert-${a.id}`}
                      data-testid="alert-row"
                      aria-current={active ? 'true' : undefined}
                      onClick={(e) => {
                        if (!(e.target as HTMLElement).closest('a, button, [role="checkbox"]')) setSelected(a.id ?? null);
                      }}
                      className={cn(
                        'animate-enter group relative flex flex-col gap-2 rounded-xl border bg-surface p-3 shadow-card transition-colors sm:flex-row sm:items-center',
                        active ? 'border-primary/60 ring-1 ring-primary/30' : 'border-border hover:border-border-strong',
                      )}
                    >
                      <span aria-hidden className={cn('absolute inset-y-2 start-0 w-1 rounded-full', SEVERITY_META[sev].solid)} />
                      <div className="flex items-start gap-3 ps-2 sm:items-center">
                        <Checkbox aria-label={ti('selectAlert', { title })} checked={checked.has(a.id ?? '')} onCheckedChange={() => setChecked((s) => toggle(s, a.id ?? ''))} />
                      </div>
                      <div className="grid min-w-0 flex-1 gap-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <SeverityBadge severity={a.severity} size="sm" />
                          <AlertStatusBadge status={a.status} size="sm" />
                          {a.unverified ? <Badge tone="warning" size="sm">{ti('unverifiedShort')}</Badge> : null}
                          {a.collapsed_count ? <Badge tone="neutral" size="sm">{ti('similar', { count: a.collapsed_count })}</Badge> : null}
                          {a.legal_hold ? <Badge tone="info" size="sm">{tg('legalHold')}</Badge> : null}
                          {fresh.has(a.id ?? '') ? <Badge tone="brand" size="sm">{ti('new')}</Badge> : null}
                        </div>
                        <Link href={`/alerts/${a.id}`} className="truncate rounded-sm font-medium outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                          {a.unverified ? <span className="sr-only">{t('unverified')}: </span> : null}
                          {title}
                        </Link>
                        <p className="truncate text-xs text-muted-foreground">
                          {names.site(a.site_id)}
                          {a.camera_id ? ` · ${names.camera(a.camera_id)}` : ''} · {ruleName(a.rule_id)} · <Time value={a.created_at ?? null} mode="relative" />
                        </p>
                      </div>
                      {canAck && a.status === 'open' ? (
                        <div className="flex flex-wrap gap-1.5" role="group" aria-label={title}>
                          <Button size="sm" disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => respond(a, 'ack')}>
                            <Check aria-hidden /> {t('actions.ack')}
                          </Button>
                          <Button size="sm" variant="outline" disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => respond(a, 'false_alarm')}>
                            <ThumbsDown aria-hidden /> {t('actions.false_alarm')}
                          </Button>
                          <Button size="sm" variant="outline" className="hidden sm:inline-flex" disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => respond(a, 'real_incident')}>
                            <Siren aria-hidden /> {t('actions.real_incident')}
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
                {list.hasNextPage ? (
                  <li className="flex justify-center py-2">
                    <Button variant="outline" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
                      {tg('loadMore')}
                    </Button>
                  </li>
                ) : null}
              </ul>
              <aside className="hidden lg:block" aria-label={ti('preview')}>
                <div className="sticky top-4">{current ? <AlertPreview alert={current} canAck={canAck} canResolve={canResolve} onRespond={respond} onSuppress={() => setSuppressFor(current)} /> : null}</div>
              </aside>
            </div>
          )}
        </>
      )}

      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent size="sm">
          <DialogHeader title={ti('shortcuts')} />
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
            {(['j', 'k', 'a', 'f', 'r', 'x', 'Enter', '/'] as const).map((k) => (
              <div key={k} className="contents">
                <dt>
                  <Kbd>{k}</Kbd>
                </dt>
                <dd className="text-muted-foreground">{ti(`keys.${k === 'Enter' ? 'enter' : k === '/' ? 'slash' : k}`)}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
      {suppressFor ? <SuppressionDialog alert={suppressFor} onClose={() => setSuppressFor(null)} /> : null}
    </>
  );
}

function toggle(s: ReadonlySet<string>, id: string) {
  const n = new Set(s);
  if (n.has(id)) n.delete(id);
  else n.add(id);
  return n;
}

function AlertPreview({ alert: a, canAck, canResolve, onRespond, onSuppress }: { alert: Alert; canAck: boolean; canResolve: boolean; onRespond: (a: Alert, act: 'ack' | 'false_alarm' | 'real_incident') => void; onSuppress: () => void }) {
  const t = useTranslations('alerts');
  const ti = useTranslations('alertInbox');
  const tg = useTranslations('monShared');
  const locale = useLocale();
  const { can } = useMe();
  const gate = useWriteGate('alerts:ack');
  const names = useNames();
  const ruleName = useRuleNames();
  const snap = useQuery({ queryKey: ['alert-snapshot', a.id], queryFn: () => api.alertSnapshotUrl(a.id ?? ''), enabled: Boolean(a.snapshot_key) && can('events:read'), retry: false, staleTime: 4 * 60_000 });
  const src = safeMediaUrl(snap.data?.url);
  const title = localized(a.title, locale);
  return (
    <Card className="overflow-hidden" data-testid="alert-preview">
      <div className="relative aspect-video bg-black">
        {snap.isLoading ? <Skeleton className="absolute inset-0 rounded-none" /> : src ? <img src={src} alt={t('snapshotOf', { title })} className="size-full object-cover" /> : <div className="grid size-full place-items-center text-xs text-white/70">{ti('noSnapshot')}</div>}
        <div className="absolute start-2 top-2 flex gap-1.5">
          <SeverityBadge severity={a.severity} size="sm" />
          <AlertStatusBadge status={a.status} size="sm" />
        </div>
      </div>
      <div className="grid gap-3 p-4">
        <div>
          <h2 className="text-base font-semibold leading-snug">{title}</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {names.site(a.site_id)}
            {a.camera_id ? ` · ${names.camera(a.camera_id)}` : ''} · <Time value={a.created_at ?? null} mode="short" />
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <dt className="text-muted-foreground">{t('rule')}</dt>
            <dd className="font-medium">{ruleName(a.rule_id)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('verification')}</dt>
            <dd className="font-medium">{a.unverified ? ti('verify.unverified') : ti('verify.verified')}</dd>
          </div>
          {a.collapsed_count ? (
            <div className="col-span-2">
              <dt className="text-muted-foreground">{ti('stormLabel')}</dt>
              <dd className="font-medium">{ti('similar', { count: a.collapsed_count })}</dd>
            </div>
          ) : null}
        </dl>
        {a.unverified ? <p className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">{t('unverified')}</p> : null}
        {canAck && a.status === 'open' ? (
          <div className="grid grid-cols-3 gap-2">
            <Button size="sm" disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => onRespond(a, 'ack')}>
              <Check aria-hidden /> {t('actions.ack')}
            </Button>
            <Button size="sm" variant="outline" disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => onRespond(a, 'false_alarm')}>
              <ThumbsDown aria-hidden /> {t('actions.false_alarm')}
            </Button>
            <Button size="sm" variant="outline" disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => onRespond(a, 'real_incident')}>
              <Siren aria-hidden /> {t('actions.real_incident')}
            </Button>
          </div>
        ) : null}
        {!canResolve && a.status !== 'resolved' && canAck ? <p className="text-[11px] text-faint">{ti('resolveNeedsManage')}</p> : null}
        <div className="flex flex-wrap gap-2 border-t border-border pt-3">
          <Button asChild size="sm" variant="secondary">
            <Link href={`/alerts/${a.id}`}>
              <ExternalLink aria-hidden /> {ti('openFull')}
            </Link>
          </Button>
          {can('incidents:write') ? (
            <Button asChild size="sm" variant="ghost">
              <Link href={`/incidents/new?alert_id=${a.id}`}>
                <FolderPlus aria-hidden /> {ti('openCase')}
              </Link>
            </Button>
          ) : null}
          {can('rules:write') && a.camera_id && a.rule_id ? (
            <Button size="sm" variant="ghost" onClick={onSuppress} disabled={!gate.allowed}>
              <ShieldOff aria-hidden /> {ti('suppress')}
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

function AlertTable({ items, canAck, onBulk }: { items: Alert[]; canAck: boolean; onBulk: (act: 'ack' | 'false_alarm', ids: string[]) => void }) {
  const t = useTranslations('alerts');
  const ti = useTranslations('alertInbox');
  const ts = useTranslations('severity');
  const tst = useTranslations('alertStatus');
  const tg = useTranslations('monShared');
  const locale = useLocale();
  const router = useRouter();
  const names = useNames();
  const ruleName = useRuleNames();
  type Row = { id: string; title: string; severity: string; status: string; site: string; camera: string; rule: string; verified: string; created: string; similar: number };
  const rows: Row[] = useMemo(
    () =>
      items.map((a) => ({
        id: a.id ?? '', title: localized(a.title, locale), severity: asSeverity(a.severity), status: a.status ?? 'open', site: names.site(a.site_id), camera: names.camera(a.camera_id), rule: ruleName(a.rule_id),
        verified: a.unverified ? 'unverified' : 'verified', created: a.created_at ?? '', similar: a.collapsed_count ?? 0,
      })),
    [items, locale, names, ruleName],
  );
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('severity', { id: 'severity', filterFn: 'inSet', sortFn: (a, b) => SEVERITY_META[asSeverity(a.original.severity)].rank - SEVERITY_META[asSeverity(b.original.severity)].rank, cell: (c) => <SeverityBadge severity={c.getValue()} size="sm" /> }),
      h.accessor('title', { id: 'title', cell: (c) => <Link href={`/alerts/${c.row.original.id}`} className="font-medium hover:underline">{c.getValue()}</Link> }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <AlertStatusBadge status={c.getValue()} size="sm" /> }),
      h.accessor('site', { id: 'site', filterFn: 'inSet' }),
      h.accessor('camera', { id: 'camera', filterFn: 'inSet' }),
      h.accessor('rule', { id: 'rule', filterFn: 'inSet' }),
      h.accessor('verified', { id: 'verified', filterFn: 'inSet', cell: (c) => ti(`verify.${c.getValue() as 'verified' | 'unverified'}`) }),
      h.accessor('similar', { id: 'similar', cell: (c) => (c.getValue() ? `+${c.getValue()}` : '—') }),
      h.accessor('created', { id: 'created', sortFn: 'datetime', cell: (c) => <Time value={c.getValue()} mode="relative" /> }),
    ],
    [h, ti],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    severity: { label: t('severity'), csv: (r) => r.severity }, title: { label: ti('colTitle'), pinned: true }, status: { label: ti('status'), csv: (r) => r.status }, site: { label: t('site') }, camera: { label: tg('camera') },
    rule: { label: t('rule') }, verified: { label: t('verification') }, similar: { label: ti('stormLabel'), align: 'end' }, created: { label: t('raisedAt'), csv: (r) => r.created },
  };
  const uniq = (k: keyof Row) => [...new Set(rows.map((r) => String(r[k])))].map((v) => ({ value: v, label: v }));
  return (
    <DataGrid
      data={rows}
      columns={columns}
      info={info}
      getRowId={(r) => r.id}
      label={t('title')}
      urlKey="ag"
      csvName="alerts"
      defaultSort="-created"
      searchPlaceholder={t('searchPlaceholder')}
      emptyTitle={t('empty')}
      emptyDescription={t('emptyHint')}
      onRowClick={(r) => router.push(`/alerts/${r.id}`)}
      facets={[
        { columnId: 'severity', label: t('severity'), options: [...SEVERITY_ORDER].map((s) => ({ value: s, label: ts(s) })) },
        { columnId: 'status', label: ti('status'), options: [...new Set(rows.map((r) => r.status))].map((s) => ({ value: s, label: tst(s as AlertStatus) })) },
        { columnId: 'site', label: t('site'), options: uniq('site') },
        { columnId: 'rule', label: t('rule'), options: uniq('rule') },
      ]}
      bulkActions={
        canAck
          ? (sel, clear) => (
              <>
                <Button size="xs" onClick={() => { onBulk('ack', sel.map((r) => r.id)); clear(); }}>
                  <Check aria-hidden /> {t('actions.ack')}
                </Button>
                <Button size="xs" variant="outline" onClick={() => { onBulk('false_alarm', sel.map((r) => r.id)); clear(); }}>
                  <ThumbsDown aria-hidden /> {t('actions.false_alarm')}
                </Button>
              </>
            )
          : undefined
      }
    />
  );
}

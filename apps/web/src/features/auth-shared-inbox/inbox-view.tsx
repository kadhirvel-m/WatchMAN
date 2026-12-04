'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Bell, BellOff, Cctv, CheckCheck, FileText, Lock, Receipt, RefreshCw, Search, Settings2, TriangleAlert, X } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { InboxItem } from '@/lib/api/types';
import { cn, localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Checkbox } from '@/components/ds/controls';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { permissionForPath, safePath, useOnline } from '@/features/auth-shared-kit/hooks';
import { nowMs } from '@/features/auth-shared-kit/utils';

export const INBOX_KEY = ['inbox'] as const;
export const UNDO_MS = 5000;
const KINDS = ['alert', 'camera', 'digest', 'billing', 'other'] as const;
type Kind = (typeof KINDS)[number];
const KIND_META: Record<Kind, { icon: typeof Bell; cls: string }> = {
  alert: { icon: TriangleAlert, cls: 'bg-sev-high-bg text-sev-high' },
  camera: { icon: Cctv, cls: 'bg-warning-bg text-warning' },
  digest: { icon: FileText, cls: 'bg-accent text-primary' },
  billing: { icon: Receipt, cls: 'bg-gold-muted text-gold' },
  other: { icon: Bell, cls: 'bg-surface-3 text-muted-foreground' },
};
const kindOf = (n: InboxItem): Kind => ((KINDS as readonly string[]).includes(n.kind ?? '') ? (n.kind as Kind) : 'other');

/** IST calendar day key (yyyy-mm-dd) so day groups follow the tenant's clock, not the browser's. */
const dayKey = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(iso)) : '0000-00-00');

/** Notification centre (/inbox): filters, kind facets, search, day groups, bulk and mark-all read with undo. */
export function InboxView() {
  const t = useTranslations('notificationCentre');
  const ts = useTranslations('screens');
  const locale = useLocale();
  const f = useFormatter();
  const router = useRouter();
  const qc = useQueryClient();
  const { can, readOnly } = useMe();
  const online = useOnline();
  const now = useNow({ updateInterval: 60_000 });

  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [kind, setKind] = useState<Kind | 'all'>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [denied, setDenied] = useState<string | null>(null);
  const [pendingCommit, setPendingCommit] = useState(false);
  /** Items created after this moment wait behind the "new" pill so the list never jumps under the pointer. */
  const [since, setSince] = useState(nowMs);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitFn = useRef<(() => void) | null>(null);

  const q = useQuery({
    queryKey: INBOX_KEY,
    queryFn: () => api.myNotifications(),
    refetchInterval: pendingCommit ? false : 20_000,
  });
  const all = useMemo(() => [...(q.data?.items ?? [])].filter((n) => n.id).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '')), [q.data]);
  // commit a pending "mark read" if the user leaves the page inside the undo window
  useEffect(() => () => commitFn.current?.(), []);

  const isNew = (n: InboxItem) => Boolean(n.created_at) && new Date(n.created_at!).getTime() > since;
  const arrived = all.filter(isNew);
  const visibleBase = all.filter((n) => !isNew(n));
  const counts = Object.fromEntries(KINDS.map((k) => [k, visibleBase.filter((n) => kindOf(n) === k).length])) as Record<Kind, number>;
  const needle = query.trim().toLocaleLowerCase(locale);
  const rows = visibleBase.filter(
    (n) =>
      (tab === 'all' || !n.read_at) &&
      (kind === 'all' || kindOf(n) === kind) &&
      (!needle || `${localized(n.title, locale)} ${localized(n.body, locale)} ${localized(n.title, locale === 'ta' ? 'en' : 'ta')}`.toLocaleLowerCase(locale).includes(needle)),
  );
  const unread = visibleBase.filter((n) => !n.read_at);
  const writeBlocked = readOnly ? t('readOnly') : !online ? t('offlineWrites') : null;

  const groups = useMemo(() => {
    const today = dayKey(now.toISOString());
    const yesterday = dayKey(new Date(now.getTime() - 86_400_000).toISOString());
    const out: { key: string; label: string; items: InboxItem[] }[] = [];
    for (const n of rows) {
      const k = dayKey(n.created_at);
      let g = out.find((x) => x.key === k);
      if (!g) {
        const label = k === today ? t('today') : k === yesterday ? t('yesterday') : f.dateTime(new Date(n.created_at ?? 0), { weekday: 'long', day: 'numeric', month: 'long' });
        g = { key: k, label, items: [] };
        out.push(g);
      }
      g.items.push(n);
    }
    return out;
  }, [rows, now, f, t]);

  /** Optimistic + undo: patch the cache now, send the reads one by one after the undo window. */
  const markRead = (ids: string[]) => {
    const targets = ids.filter((id) => all.find((n) => n.id === id && !n.read_at));
    if (!targets.length || writeBlocked) return;
    commitFn.current?.();
    void qc.cancelQueries({ queryKey: INBOX_KEY });
    const snapshot = qc.getQueryData<{ items: InboxItem[] }>(INBOX_KEY);
    const stamp = new Date().toISOString();
    qc.setQueryData<{ items: InboxItem[] }>(INBOX_KEY, (prev) => (prev ? { items: prev.items.map((n) => (targets.includes(n.id ?? '') ? { ...n, read_at: stamp } : n)) } : prev));
    setSelected(new Set());
    setPendingCommit(true);
    const commit = async () => {
      commitFn.current = null;
      if (commitTimer.current) clearTimeout(commitTimer.current);
      commitTimer.current = null;
      const failed: string[] = [];
      for (const id of targets) {
        try {
          await api.readNotification(id);
        } catch {
          failed.push(id);
        }
      }
      setPendingCommit(false);
      if (failed.length) {
        qc.setQueryData<{ items: InboxItem[] }>(INBOX_KEY, (prev) => (prev ? { items: prev.items.map((n) => (failed.includes(n.id ?? '') ? { ...n, read_at: null } : n)) } : prev));
        toast.error(t('markFailed', { count: failed.length }));
      }
      void qc.invalidateQueries({ queryKey: INBOX_KEY });
    };
    commitFn.current = () => void commit();
    commitTimer.current = setTimeout(() => void commit(), UNDO_MS);
    toast.success(t('markedRead', { count: targets.length }), {
      duration: UNDO_MS,
      action: {
        label: t('undo'),
        onClick: () => {
          if (commitTimer.current) clearTimeout(commitTimer.current);
          commitTimer.current = null;
          commitFn.current = null;
          qc.setQueryData(INBOX_KEY, snapshot);
          setPendingCommit(false);
        },
      },
    });
  };

  const open = (n: InboxItem) => {
    const path = safePath(n.link);
    if (!path) return;
    const perm = permissionForPath(path);
    if (perm !== undefined && perm !== null && !can(perm)) {
      setDenied(n.id ?? null);
      return;
    }
    if (!n.read_at && n.id && !writeBlocked) void api.readNotification(n.id).then(() => qc.invalidateQueries({ queryKey: INBOX_KEY })).catch(() => undefined);
    router.push(path);
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const selectableIds = rows.filter((n) => !n.read_at).map((n) => n.id!);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));

  return (
    <div className="mx-auto w-full max-w-4xl" data-testid="inbox">
      <PageHeader
        title={ts('notificationCentre')}
        description={t('description')}
        meta={
          q.dataUpdatedAt ? (
            <span className="inline-flex items-center gap-1.5" data-testid="inbox-updated">
              {t('updated')} <Time value={new Date(q.dataUpdatedAt).toISOString()} mode="relative" />
              <IconButton label={t('refresh')} size="sm" variant="ghost" onClick={() => void q.refetch()} disabled={q.isFetching}>
                <RefreshCw aria-hidden className={cn(q.isFetching && 'animate-spin')} />
              </IconButton>
            </span>
          ) : null
        }
        actions={
          <>
            <Button variant="secondary" onClick={() => markRead(unread.map((n) => n.id!))} disabled={!unread.length || Boolean(writeBlocked)} title={writeBlocked ?? undefined} data-testid="mark-all-read">
              <CheckCheck aria-hidden />
              {t('markAllRead')}
            </Button>
            <Button asChild variant="ghost">
              <Link href="/account/notifications">
                <Settings2 aria-hidden />
                {t('preferences')}
              </Link>
            </Button>
          </>
        }
      />

      {writeBlocked ? (
        <p className="mb-3 flex items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground" role="status">
          <Lock className="size-3.5 shrink-0" aria-hidden />
          {writeBlocked}
        </p>
      ) : null}

      <Card className="overflow-hidden">
        <div className="grid gap-3 border-b border-border p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              label={t('filter')}
              value={tab}
              onValueChange={setTab}
              options={[
                { value: 'all', label: t('all') },
                { value: 'unread', label: unread.length ? t('unreadCount', { count: unread.length }) : t('unread') },
              ]}
            />
            <div className="min-w-48 flex-1">
              <Input
                type="search"
                leading={<Search />}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('searchPlaceholder')}
                aria-label={t('search')}
                trailing={
                  query ? (
                    <IconButton label={t('clearSearch')} size="sm" variant="ghost" onClick={() => setQuery('')}>
                      <X aria-hidden />
                    </IconButton>
                  ) : undefined
                }
              />
            </div>
          </div>
          <div role="group" aria-label={t('kinds')} className="flex flex-wrap gap-1.5">
            {(['all', ...KINDS] as const).map((k) => {
              const n = k === 'all' ? visibleBase.length : counts[k];
              if (k !== 'all' && n === 0) return null;
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kind === k}
                  onClick={() => setKind(k)}
                  className={cn(
                    'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40',
                    kind === k ? 'border-brand-line bg-accent text-primary' : 'border-border bg-surface-2 text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t(`kind.${k}`)}
                  <span className="tabular text-2xs opacity-80">{n}</span>
                </button>
              );
            })}
          </div>
        </div>

        {arrived.length ? (
          <div className="flex justify-center border-b border-border bg-accent/40 py-2">
            <Button size="sm" variant="secondary" onClick={() => setSince(nowMs())} data-testid="new-arrivals">
              <ArrowUp aria-hidden />
              {t('newArrivals', { count: arrived.length })}
            </Button>
          </div>
        ) : null}

        {selected.size ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2 px-4 py-2" role="region" aria-label={t('bulk')}>
            <span className="text-xs font-medium">{t('selected', { count: selected.size })}</span>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                {t('clearSelection')}
              </Button>
              <Button size="sm" onClick={() => markRead([...selected])} disabled={Boolean(writeBlocked)} data-testid="mark-selected-read">
                <CheckCheck aria-hidden />
                {t('markSelectedRead')}
              </Button>
            </div>
          </div>
        ) : null}

        {q.data === undefined ? (
          q.isPending ? (
            <LoadingRegion label={t('loading')} className="grid gap-0 p-0">
              {Array.from({ length: 5 }, (_, i) => (
                <div key={i} className="flex gap-3 border-b border-border-subtle px-4 py-3.5">
                  <Skeleton className="size-8 rounded-lg" />
                  <div className="grid flex-1 gap-2">
                    <Skeleton className="h-3.5 w-2/3" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                </div>
              ))}
            </LoadingRegion>
          ) : (
            <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          )
        ) : rows.length === 0 ? (
          visibleBase.length === 0 ? (
            <EmptyState icon={<BellOff />} title={t('emptyTitle')} description={t('emptyHint')} action={<Button asChild variant="secondary" size="sm"><Link href="/account/notifications">{t('preferences')}</Link></Button>} />
          ) : tab === 'unread' && !needle && kind === 'all' ? (
            <EmptyState icon={<CheckCheck />} title={t('caughtUp')} description={t('caughtUpHint')} />
          ) : (
            <EmptyState icon={<Search />} title={t('noMatch')} description={t('noMatchHint')} action={<Button variant="secondary" size="sm" onClick={() => { setQuery(''); setKind('all'); setTab('all'); }}>{t('clearFilters')}</Button>} />
          )
        ) : (
          <div>
            {q.error ? <ErrorState compact error={q.error} onRetry={() => void q.refetch()} className="border-b border-border" /> : null}
            {selectableIds.length && !writeBlocked ? (
              <label className="flex items-center gap-2.5 border-b border-border-subtle px-4 py-2 text-xs text-muted-foreground">
                <Checkbox checked={allSelected} onCheckedChange={(v) => setSelected(v ? new Set(selectableIds) : new Set())} aria-label={t('selectAllUnread')} />
                {t('selectAllUnread')}
              </label>
            ) : null}
            {groups.map((g) => (
              <section key={g.key} aria-labelledby={`day-${g.key}`}>
                <h2 id={`day-${g.key}`} className="sticky top-0 z-[1] border-b border-border-subtle bg-surface/95 px-4 py-1.5 text-2xs font-semibold uppercase tracking-wide text-faint backdrop-blur">
                  {g.label}
                </h2>
                <ul>
                  {g.items.map((n) => {
                    const k = KIND_META[kindOf(n)];
                    const Icon = k.icon;
                    const path = safePath(n.link);
                    const isDenied = denied === n.id;
                    const title = localized(n.title, locale);
                    return (
                      <li key={n.id} data-testid="inbox-item" data-unread={!n.read_at} className="group flex items-start gap-3 border-b border-border-subtle px-4 py-3 last:border-b-0 hover:bg-surface-2/60">
                        {!n.read_at && !writeBlocked ? (
                          <Checkbox className="mt-2" checked={selected.has(n.id!)} onCheckedChange={() => toggle(n.id!)} aria-label={t('selectItem', { title })} />
                        ) : (
                          <span className="w-4 shrink-0" aria-hidden />
                        )}
                        <span aria-hidden className={cn('mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg [&_svg]:size-4', k.cls)}>
                          <Icon />
                        </span>
                        <div className="grid min-w-0 flex-1 gap-0.5">
                          {path ? (
                            <button type="button" onClick={() => open(n)} className={cn('text-start text-[13px] leading-5 outline-none hover:underline focus-visible:underline', n.read_at ? 'text-muted-foreground' : 'font-semibold text-foreground')}>
                              {title}
                            </button>
                          ) : (
                            <p className={cn('text-[13px] leading-5', n.read_at ? 'text-muted-foreground' : 'font-semibold')}>{title}</p>
                          )}
                          <p className="text-xs text-muted-foreground">{localized(n.body, locale)}</p>
                          <div className="flex flex-wrap items-center gap-2 text-2xs text-faint">
                            <Time value={n.created_at ?? null} mode="relative" />
                            <span aria-hidden>·</span>
                            <span>{t(`kind.${kindOf(n)}`)}</span>
                          </div>
                          {isDenied ? (
                            <p role="alert" className="mt-1 flex items-center gap-1.5 rounded-md bg-surface-3 px-2 py-1 text-xs text-muted-foreground" data-testid="link-denied">
                              <Lock className="size-3.5" aria-hidden />
                              {t('linkDenied')}
                            </p>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {!n.read_at ? (
                            <>
                              <Badge tone="brand" size="sm" className="hidden sm:inline-flex">
                                {t('new')}
                              </Badge>
                              <IconButton label={t('markOneRead', { title })} size="sm" variant="ghost" onClick={() => markRead([n.id!])} disabled={Boolean(writeBlocked)} className="opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                                <CheckCheck aria-hidden />
                              </IconButton>
                            </>
                          ) : (
                            <span className="sr-only">{t('read')}</span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </Card>
      <p className="mt-3 text-center text-2xs text-faint">{t('retention')}</p>
    </div>
  );
}

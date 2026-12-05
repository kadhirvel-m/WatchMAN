'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { parseAsString, parseAsStringLiteral, useQueryStates } from 'nuqs';
import { Cctv, Info, Maximize2, Pause, Radio, RotateCcw, Search, Share2 } from 'lucide-react';
import Link from 'next/link';
import { api } from '@/lib/api/client';
import { useCameras, useNames, useSites } from '@/lib/api/hooks';
import { isMockMode } from '@/lib/env';
import type { Severity } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { useHydrated } from '@/components/ds/client-only';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { Tooltip } from '@/components/ds/tooltip';
import { tileState } from '@/components/wm/camera-tile';
import { LayoutSwitch, LiveWall, type WallLayout } from '@/components/wm/live-wall';
import { SEVERITY_META, asSeverity } from '@/components/wm/severity';
import { useShell } from '@/components/shell/shell-context';
import { useLiveSessions } from './use-live-sessions';

const LAYOUTS = ['1', '4', '9', '16'] as const;
const FILTERS = ['all', 'alerts', 'issues'] as const;
const ORDER_KEY = 'wm.wall.order';

function loadOrder(tenant: string): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(`${ORDER_KEY}.${tenant}`) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function safeImageUrl(url: string | undefined): string | null {
  if (!url) return null;
  if (/^data:image\/(jpeg|png|webp|svg\+xml)[;,]/i.test(url)) return url;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function LiveView() {
  const t = useTranslations('live');
  const tl = useTranslations('monLive');
  const router = useRouter();
  const { me, can, activeTenant } = useMe();
  const { siteId, setSiteId } = useShell();
  const names = useNames();
  const sites = useSites();
  const cams = useQuery({ queryKey: ['cameras', { site: '' }], queryFn: () => api.cameras({}), select: (p) => p.items, staleTime: 10_000, refetchInterval: 15_000 });
  useCameras(); // keep the shared key warm for names
  const openQ = useQuery({ queryKey: ['alerts', { status: 'open', scope: 'triage' }], queryFn: () => api.alerts({ status: 'open', limit: 100 }), enabled: can('alerts:read'), refetchInterval: 30_000 });
  const now = useNow({ updateInterval: 1000 }).getTime();

  const hydrated = useHydrated();
  const [view, setView] = useQueryStates(
    { layout: parseAsStringLiteral(LAYOUTS).withDefault('9'), show: parseAsStringLiteral(FILTERS).withDefault('all'), q: parseAsString.withDefault(''), fs: parseAsStringLiteral(['1'] as const) },
    { history: 'replace', clearOnDefault: true },
  );
  const layout = Number(view.layout) as WallLayout;
  const tenantKey = me.active_tenant_id ?? 'none';
  const [order, setOrder] = useState<string[]>([]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate the saved wall order after mount (localStorage is client-only)
    setOrder(loadOrder(tenantKey));
  }, [tenantKey]);
  const saveOrder = (ids: string[]) => {
    setOrder(ids);
    try {
      window.localStorage.setItem(`${ORDER_KEY}.${tenantKey}`, JSON.stringify(ids));
    } catch {
      /* ignore quota / private mode */
    }
  };

  const alerts = (() => {
    const m = new Map<string, { severity: Severity; count: number }>();
    for (const a of hydrated ? (openQ.data?.items ?? []) : []) {
      if (!a.camera_id || a.status !== 'open') continue;
      const sev = asSeverity(a.severity);
      const cur = m.get(a.camera_id);
      m.set(a.camera_id, { severity: cur && SEVERITY_META[cur.severity].rank >= SEVERITY_META[sev].rank ? cur.severity : sev, count: (cur?.count ?? 0) + 1 });
    }
    return m;
  })();

  const all = hydrated ? (cams.data ?? []) : [];
  const needle = view.q.trim().toLowerCase();
  const filtered = all.filter(
    (c) =>
      (!siteId || c.site_id === siteId) &&
      (view.show === 'all' || (view.show === 'alerts' ? alerts.has(c.id ?? '') : tileState(c.status) !== 'online')) &&
      (!needle || `${c.name ?? ''} ${names.site(c.site_id)}`.toLowerCase().includes(needle)),
  );
  const issues = all.filter((c) => (!siteId || c.site_id === siteId) && tileState(c.status) !== 'online').length;
  const withAlerts = all.filter((c) => (!siteId || c.site_id === siteId) && alerts.has(c.id ?? '')).length;

  // Real mode: refresh a signed snapshot per visible-ish camera. Mock mode renders simulated scenes instead
  // (the mock snapshot endpoint is audited per call, so we do not hammer it for a demo).
  const snapshotTargets = isMockMode ? [] : filtered.filter((c) => tileState(c.status) !== 'offline').slice(0, 32);
  const snaps = useQueries({
    queries: snapshotTargets.map((c) => ({
      queryKey: ['snapshot', c.id],
      queryFn: () => api.cameraSnapshot(c.id ?? ''),
      refetchInterval: () => (typeof document === 'undefined' || document.visibilityState !== 'visible' ? (false as const) : 10_000),
      retry: false,
      gcTime: 0,
    })),
  });
  // Live sessions for the tiles on the first wall page (saved order first); paused while the tab is hidden.
  const visibleIds = (() => {
    const byId = new Map(filtered.map((c) => [c.id ?? '', c]));
    const ids = [...order.filter((id) => byId.has(id)), ...filtered.map((c) => c.id ?? '').filter((id) => !order.includes(id))];
    return ids.filter((id) => tileState(byId.get(id)?.status) !== 'offline').slice(0, layout);
  })();
  const live = useLiveSessions(visibleIds, { enabled: hydrated && can('cameras:live') });
  const snapshots = (() => {
    const m = new Map<string, string>();
    for (const [cam, sess] of live.sessions) {
      const url = isMockMode ? null : safeImageUrl(sess.snapshotUrl ?? undefined);
      if (url) m.set(cam, url);
    }
    snapshotTargets.forEach((c, i) => {
      const url = safeImageUrl(snaps[i]?.data?.url);
      if (url && c.id) m.set(c.id, url);
    });
    return m;
  })();

  // Sessions with a playable stream (HLS via hls.js or native, or MP4) play video in their tile.
  const streams = (() => {
    const m = new Map<string, string>();
    if (isMockMode) return m;
    for (const [cam, sess] of live.sessions) if (sess.url) m.set(cam, sess.url);
    return m;
  })();

  const refreshedAgo = cams.dataUpdatedAt ? Math.max(0, Math.round((now - cams.dataUpdatedAt) / 1000)) : null;
  const notice = (
    <Tooltip content={t('snapshotModeHint')}>
      <span tabIndex={0} className="rounded-full outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" data-testid="snapshot-mode-chip">
        <Badge tone="info">
          <Info aria-hidden />
          {t('snapshotMode')}
        </Badge>
      </span>
    </Tooltip>
  );

  return (
    <div data-testid="live-view">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        meta={
          <>
            {notice}
            {hydrated ? <span className="tabular">{t('summary', { shown: filtered.length, total: all.length })}</span> : null}
            {hydrated && refreshedAgo !== null ? <span className="tabular text-faint">{t('refreshed', { seconds: refreshedAgo })}</span> : null}
            {hydrated ? (
              <span className="inline-flex items-center gap-1 text-faint" data-testid="live-sessions" aria-live="polite">
                {live.paused ? <Pause className="size-3" aria-hidden /> : <Radio className="size-3" aria-hidden />}
                {live.paused ? tl('paused') : tl('sessions', { count: live.active })}
                {live.maxViewers ? ` · ${tl('maxViewers', { count: live.maxViewers })}` : ''}
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            <LayoutSwitch value={layout} onChange={(l) => void setView({ layout: String(l) as (typeof LAYOUTS)[number] })} label={t('layout')} />
            <Button asChild variant="ghost" size="sm">
              <Link href="/live/shares">
                <Share2 aria-hidden />
                <span className="hidden sm:inline">{tl('shares')}</span>
              </Link>
            </Button>
            <Button variant="secondary" size="sm" onClick={() => void setView({ fs: '1' })} data-testid="wall-fullscreen">
              <Maximize2 aria-hidden />
              {t('wallMode')}
            </Button>
          </>
        }
      />

      <Card className="mb-3 flex flex-wrap items-center gap-2 p-2">
        <Select
          size="sm"
          label={t('site')}
          className="w-full min-w-40 sm:w-52"
          value={siteId || 'all'}
          onValueChange={(v) => setSiteId(v === 'all' ? '' : v)}
          options={[{ value: 'all', label: t('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))]}
        />
        <SegmentedControl
          label={t('show')}
          value={view.show}
          onValueChange={(v) => void setView({ show: v })}
          options={[
            { value: 'all', label: t('filters.all') },
            { value: 'alerts', label: withAlerts ? `${t('filters.alerts')} ${withAlerts}` : t('filters.alerts') },
            { value: 'issues', label: issues ? `${t('filters.issues')} ${issues}` : t('filters.issues') },
          ]}
        />
        <div className="min-w-40 flex-1 sm:max-w-64">
          <Input type="search" className="h-8" leading={<Search />} value={view.q} onChange={(e) => void setView({ q: e.target.value })} placeholder={t('search')} aria-label={t('search')} />
        </div>
        {order.length ? (
          <Button variant="ghost" size="sm" className="ms-auto" onClick={() => saveOrder([])}>
            <RotateCcw aria-hidden />
            {t('resetOrder')}
          </Button>
        ) : null}
      </Card>

      {!hydrated || cams.isPending ? (
        <LoadingRegion className="grid grid-cols-2 gap-2 md:grid-cols-3">
          {Array.from({ length: 9 }, (_, i) => (
            <Skeleton key={i} className="aspect-video h-auto rounded-lg" />
          ))}
        </LoadingRegion>
      ) : cams.error && !cams.data ? (
        <Card>
          <ErrorState error={cams.error} onRetry={() => void cams.refetch()} />
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Cctv />}
            title={all.length ? t('emptyFiltered') : t('empty')}
            description={all.length ? t('emptyFilteredHint') : t('emptyHint')}
            action={
              all.length ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setSiteId('');
                    void setView({ show: 'all', q: '' });
                  }}
                >
                  {t('clearFilters')}
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <LiveWall
          cameras={filtered}
          layout={layout}
          onLayoutChange={(l) => void setView({ layout: String(l) as (typeof LAYOUTS)[number] })}
          order={order}
          onOrderChange={saveOrder}
          siteName={names.site}
          alerts={alerts}
          snapshots={snapshots}
          streams={streams}
          simulate={isMockMode}
          mode="snapshot"
          fullscreen={view.fs === '1'}
          onFullscreenChange={(on) => void setView({ fs: on ? '1' : null })}
          title={[activeTenant?.name, siteId ? names.site(siteId) : t('allSites')].filter(Boolean).join(' · ')}
          notice={
            <span className="hidden h-5 items-center gap-1 rounded bg-white/10 px-1.5 text-[10px] font-medium text-white/80 sm:inline-flex">
              <Info className="size-3" aria-hidden />
              {t('snapshotMode')}
            </span>
          }
          onOpenCamera={(id) => router.push(`/live/${id}`)}
        />
      )}
    </div>
  );
}

'use client';
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { BellRing, Languages, LogOut, Menu, Search, SwatchBook } from 'lucide-react';
import { NAV, visibleAccountNav, visibleNav } from '@/lib/nav';
import { APP_ROUTE_KEYS } from '@/lib/screens/route-keys';
import { applyDisplayPrefs } from '@/features/auth-shared-kit/a11y-prefs';
import { CHANGELOG, CHANGELOG_SEEN_KEY, portalOf } from '@/features/auth-shared-help/changelog-entries';
import { isMockMode } from '@/lib/env';
import { api } from '@/lib/api/client';
import { useLiveUpdates, type LiveAlert, type LiveStatus } from '@/lib/realtime';
import { useNames } from '@/lib/api/hooks';
import { enablePush, pushSupported } from '@/lib/push';
import { setLocale } from '@/i18n/actions';
import { endViewAs, signOut } from '@/app/actions';
import { cn, localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { useOnline } from '@/components/common/use-online';
import { Avatar } from '@/components/ds/avatar';
import { StatusDot, type StatusTone } from '@/components/ds/badge';
import { Banner } from '@/components/ds/banner';
import { Button, IconButton } from '@/components/ds/button';
import { useHydrated } from '@/components/ds/client-only';
import { Kbd } from '@/components/ds/kbd';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ds/menu';
import { Breadcrumbs, type Crumb } from '@/components/ds/page';
import { Sheet, SheetContent } from '@/components/ds/sheet';
import { ThemeToggle } from '@/components/ds/theme';
import { toast } from '@/components/ds/toast';
import { Tooltip } from '@/components/ds/tooltip';
import { BrandMark, Wordmark } from './brand';
import { NAV_ICONS } from './icons';
import { GlobalPalette } from './global-palette';
import { NotificationsBell } from './notifications';
import { ScopeSwitcher } from './scope-switcher';
import { ShellProvider, useShell } from './shell-context';
import { NavList, Sidebar } from './sidebar';

const LIVE_TONE: Record<LiveStatus, StatusTone> = { live: 'online', polling: 'online', offline: 'offline', connecting: 'idle' };

function LiveIndicator({ status, compact }: { status: LiveStatus; compact?: boolean }) {
  const t = useTranslations('shell.live');
  return (
    <Tooltip content={t(`${status}Hint`)} side={compact ? 'right' : 'bottom'}>
      <span tabIndex={0} role="status" aria-live="polite" data-testid="live-indicator" data-status={status} className={cn('inline-flex h-7 items-center gap-1.5 rounded-md text-xs text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring', compact ? 'w-9 justify-center' : 'px-1.5')}>
        <StatusDot tone={LIVE_TONE[status]} pulse={status === 'live' || status === 'polling'} />
        <span className={compact ? 'sr-only' : undefined}>{t(status)}</span>
      </span>
    </Tooltip>
  );
}

/** Registry route patterns (e.g. `/dealer/customers/[id]`) as matchers, most specific (fewest dynamic segments) first. */
const ROUTE_MATCHERS = APP_ROUTE_KEYS.map(([route, key]) => ({
  key,
  dynamic: (route.match(/\[/g) ?? []).length,
  // Registry routes only contain [a-z0-9-/] and [param] segments, so no escaping is needed.
  re: new RegExp(`^${route.replace(/\[[^/]+?\]/g, '[^/]+')}$`),
})).sort((a, b) => a.dynamic - b.dynamic);
const screenKeyFor = (path: string) => ROUTE_MATCHERS.find((m) => m.re.test(path))?.key;

/**
 * Breadcrumbs: nav group › nav item › each deeper registered screen on the way to the current path (e.g.
 * Technician › Jobs › Job › Checklist). Detail pages may name themselves with `useCrumb(label)`; otherwise the
 * screen title from the registry is used, never a bare "…".
 */
function useCrumbs(): Crumb[] {
  const tn = useTranslations('nav');
  const ts = useTranslations('screens');
  const pathname = usePathname();
  const { crumb } = useShell();
  return useMemo(() => {
    let best: { group: (typeof NAV)[number]; item: (typeof NAV)[number]['items'][number] } | null = null;
    for (const g of NAV) {
      for (const i of g.items) {
        if ((pathname === i.href || pathname.startsWith(`${i.href}/`)) && (!best || i.href.length > best.item.href.length)) best = { group: g, item: i };
      }
    }
    if (!best) return [];
    const out: Crumb[] = [{ label: tn(`groups.${best.group.key}`) }, { label: tn(`items.${best.item.key}`), href: best.item.href }];
    const rest = pathname.slice(best.item.href.length).split('/').filter(Boolean);
    let path = best.item.href;
    rest.forEach((seg, i) => {
      path = `${path}/${seg}`;
      const last = i === rest.length - 1;
      const key = screenKeyFor(path);
      if (last) out.push({ label: crumb ?? (key ? ts(key) : seg) });
      else if (key) out.push({ label: ts(key), href: path });
    });
    return out;
  }, [pathname, crumb, tn, ts]);
}

function TopBar({ onOpenMenu, live }: { onOpenMenu: () => void; live: LiveStatus }) {
  const t = useTranslations('shell');
  const tp = useTranslations('palette');
  const tna = useTranslations('nav.account');
  const locale = useLocale();
  const router = useRouter();
  const { me, can } = useMe();
  const { openPalette } = useShell();
  const crumbs = useCrumbs();
  const [pending, start] = useTransition();
  const next = locale === 'en' ? 'ta' : 'en';
  const tenantScope = can('dashboard:view');
  return (
    <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background/85 px-3 backdrop-blur-md sm:px-4 lg:px-6">
      <IconButton label={t('openMenu')} tooltip={false} className="lg:hidden" onClick={onOpenMenu}>
        <Menu aria-hidden />
      </IconButton>
      <Link href="/" className="flex items-center gap-2 lg:hidden" aria-label="WatchMAN">
        <BrandMark className="size-7" />
        <Wordmark className="hidden min-[420px]:inline" />
      </Link>
      <Breadcrumbs items={crumbs} label={t('breadcrumbs')} className="hidden lg:block" />

      <div className="ms-auto flex items-center gap-0.5 sm:gap-1">
        <button
          type="button"
          onClick={openPalette}
          data-testid="palette-trigger"
          aria-keyshortcuts="Meta+K Control+K"
          className="me-1 hidden h-8 w-56 items-center gap-2 rounded-md border border-border bg-surface px-2.5 text-start text-[13px] text-faint outline-none transition-colors hover:border-border-strong hover:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:flex xl:w-72"
        >
          <Search className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{tp('trigger')}</span>
          <span aria-hidden className="flex">
            <Kbd>⌘K</Kbd>
          </span>
        </button>
        <IconButton label={tp('label')} tooltip={false} className="md:hidden" onClick={openPalette}>
          <Search aria-hidden />
        </IconButton>
        {tenantScope ? (
          <span className="hidden sm:inline-flex">
            <LiveIndicator status={live} />
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          data-testid="locale-toggle"
          className="px-2"
          onClick={() =>
            start(async () => {
              await setLocale(next);
              router.refresh();
            })
          }
        >
          <Languages aria-hidden />
          <span className="sr-only">{t('switchLanguage')}: </span>
          <span lang={next}>{next === 'ta' ? 'தமிழ்' : 'EN'}</span>
        </Button>
        <ThemeToggle />
        {tenantScope ? <NotificationsBell /> : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="account-menu"
              className="ms-1 rounded-full outline-none ring-offset-2 ring-offset-background transition-shadow hover:ring-2 hover:ring-border-strong focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:ring-2 data-[state=open]:ring-border-strong"
            >
              <span className="sr-only">
                {t('account')}: {me.user.full_name}
              </span>
              <span aria-hidden className="flex">
                <Avatar name={me.user.full_name} size="md" />
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-60">
            <div className="flex items-center gap-2.5 px-2 py-2">
              <Avatar name={me.user.full_name} size="md" />
              <div className="grid min-w-0">
                <span className="truncate text-[13px] font-medium">{me.user.full_name}</span>
                <span className="truncate text-xs text-faint">{me.roles.map((r) => t(`roles.${r}`)).join(', ')}</span>
              </div>
            </div>
            <DropdownMenuSeparator />
            {visibleAccountNav(me.permissions).map((item) => {
              const Icon = NAV_ICONS[item.icon];
              return (
                <DropdownMenuItem key={item.href} icon={<Icon aria-hidden />} onSelect={() => router.push(item.href)}>
                  {tna(item.key)}
                  {item.href === '/changelog' ? <ChangelogUnread /> : null}
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
            {pushSupported() ? (
              <DropdownMenuItem
                icon={<BellRing aria-hidden />}
                onSelect={async () => {
                  const r = await enablePush(me.user.locale).catch(() => 'denied' as const);
                  (r === 'granted' ? toast.success : toast.info)(t(`push.${r}`));
                }}
              >
                {t('push.enable')}
              </DropdownMenuItem>
            ) : null}
            {isMockMode || can('admin:overview') ? (
              <DropdownMenuItem icon={<SwatchBook aria-hidden />} onSelect={() => router.push('/styleguide')}>
                {tp('styleguide')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem icon={<LogOut aria-hidden />} onSelect={() => start(() => signOut())} data-testid="sign-out">
              {t('signOut')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}

/** "N new" pill on the account-menu changelog item: entries for the user's portal newer than the last visit. */
function ChangelogUnread() {
  const t = useTranslations('shell');
  const { me, permissions } = useMe();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let seen = '';
    try {
      seen = window.localStorage.getItem(`${CHANGELOG_SEEN_KEY}:${me.user.id}`) ?? '';
    } catch {
      return;
    }
    const portal = portalOf([...permissions]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is client-only; read when the menu opens
    setCount(CHANGELOG.filter((e) => e.portals.includes(portal) && e.date > seen).length);
  }, [me.user.id, permissions]);
  if (!count) return null;
  return (
    <span data-testid="changelog-unread-badge" className="ms-auto rounded-full bg-primary px-1.5 py-px text-2xs font-semibold text-primary-foreground">
      <span aria-hidden>{count > 9 ? '9+' : count}</span>
      <span className="sr-only">{t('changelogNew', { count })}</span>
    </span>
  );
}

/** Non-payment strip from /me billing state: grace (pay by date), read-only, or paused monitoring. */
function BillingBanner() {
  const t = useTranslations('shell.billing');
  const fmt = useFormatter();
  const { me, can } = useMe();
  const hydrated = useHydrated();
  const billing = me.billing;
  if (!hydrated || !billing || billing.state === 'active') return null;
  const kind = billing.state === 'grace' ? 'warning' : billing.state === 'read_only' ? 'readonly' : 'error';
  const action = can('billing:manage') ? (
    <Link href="/billing" className="font-medium underline underline-offset-2">
      {t('pay')}
    </Link>
  ) : (
    <span className="text-xs opacity-90">{t('contact')}</span>
  );
  const text =
    billing.state === 'grace'
      ? billing.grace_until
        ? t('grace', { date: fmt.dateTime(new Date(billing.grace_until), { dateStyle: 'medium' }) })
        : t('graceNoDate')
      : t(billing.state);
  return (
    <Banner kind={kind} data-testid="billing-banner" action={action}>
      {text}
    </Banner>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const t = useTranslations('shell');
  const tn = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const { me, can } = useMe();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const groups = useMemo(() => visibleNav(me.permissions), [me.permissions]);
  const tenantScope = can('dashboard:view');
  const names = useNames(tenantScope);
  const online = useOnline();
  const hydrated = useHydrated();
  const fmt = useFormatter();

  const emergency = useQuery({ queryKey: ['emergency', 'active'], queryFn: () => api.emergencies(), enabled: can('emergency:read') && tenantScope, refetchInterval: 30_000 });
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, enabled: tenantScope && can('alerts:read'), refetchInterval: 30_000 });

  const onAlert = useCallback(
    (a: LiveAlert) => {
      const fn = a.severity === 'critical' || a.severity === 'high' ? toast.error : toast.info;
      fn(localized(a.title, locale), { description: names.camera(a.camera_id), action: { label: t('view'), onClick: () => router.push(`/alerts/${a.id}`) } });
    },
    [locale, router, t, names],
  );
  const live = useLiveUpdates(tenantScope ? me.active_tenant_id : null, onAlert, can('alerts:read'));
  const openPalette = useCallback(() => setPaletteOpen(true), []);

  // Device display preferences (text size, reduced motion) saved on the profile page hold on every page.
  useEffect(() => {
    applyDisplayPrefs();
  }, []);

  // "/" focuses search like most ops tools (ignored while typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      e.preventDefault();
      setPaletteOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Active emergencies: the live query when this user can read it (it refreshes after a stop), otherwise the
  // /me snapshot (every role, incl. drills). Drill flags come from the snapshot.
  const activeEmergencies = useMemo(() => {
    if (!hydrated) return [];
    const snapshot = me.active_emergencies ?? [];
    const drill = new Map(snapshot.map((e) => [e.id, e.is_drill]));
    if (emergency.isSuccess) return (emergency.data?.items ?? []).map((e) => ({ id: e.id, action: e.action, drill: drill.get(e.id) ?? false }));
    return snapshot.map((e) => ({ id: e.id, action: e.action, drill: e.is_drill }));
  }, [hydrated, me.active_emergencies, emergency.isSuccess, emergency.data]);
  const activeMaintenance = hydrated ? (me.active_maintenance ?? []) : [];
  const maintenanceUntil = activeMaintenance.reduce((max, m) => (m.ends_at > max ? m.ends_at : max), activeMaintenance[0]?.ends_at ?? '');
  const counts = { '/alerts': hydrated ? (dash.data?.alerts.open_total ?? 0) : 0 };

  return (
    <MotionConfig reducedMotion="user">
      <ShellProvider live={live} openPalette={openPalette}>
        <ShellFrame
          skipLabel={t('skipToContent')}
          sidebar={(collapsed, setCollapsed) => (
            <Sidebar
              groups={groups}
              collapsed={collapsed}
              onCollapsedChange={setCollapsed}
              counts={counts}
              header={tenantScope ? <ScopeSwitcher collapsed={collapsed} enabled={tenantScope} /> : undefined}
              footer={tenantScope ? <LiveIndicator status={live} compact={collapsed} /> : <span />}
            />
          )}
        >
          <TopBar onOpenMenu={() => setMobileOpen(true)} live={live} />

          <div aria-live="polite">
            {!online || live === 'offline' ? (
              <Banner kind="offline" data-testid="offline-banner">
                {t('offlineBanner')}
              </Banner>
            ) : null}
            {isMockMode ? <Banner kind="demo">{t('mockMode')}</Banner> : null}
            {me.view_as ? (
              <Banner
                kind="viewas"
                data-testid="view-as-banner"
                action={
                  <form action={endViewAs}>
                    <Button type="submit" size="xs" variant="outline">
                      {t('viewAs.end')}
                    </Button>
                  </form>
                }
              >
                {t('viewAs.banner', { tenant: me.view_as.tenant_name })}
              </Banner>
            ) : null}
            {activeEmergencies.length > 0 ? (
              <Banner
                kind="emergency"
                data-testid="emergency-banner"
                action={
                  <Link href="/emergency" className="underline underline-offset-2">
                    {t('manage')}
                  </Link>
                }
              >
                <span className="font-semibold">{t('emergencyActive', { count: activeEmergencies.length })}</span>
                <span className="hidden sm:inline">
                  {' · '}
                  {activeEmergencies
                    .map((e) => `${t.has(`emergencyAction.${e.action}`) ? t(`emergencyAction.${e.action}`) : e.action}${e.drill ? ` (${t('emergencyDrill')})` : ''}`)
                    .join(', ')}
                </span>
              </Banner>
            ) : null}
            <BillingBanner />
            {activeMaintenance.length > 0 ? (
              <Banner kind="maintenance" data-testid="maintenance-banner">
                {t('maintenanceBanner', { count: activeMaintenance.length, until: fmt.dateTime(new Date(maintenanceUntil), { dateStyle: 'medium', timeStyle: 'short' }) })}
                <span className="hidden sm:inline"> · {[...new Set(activeMaintenance.map((m) => (t.has(`maintenanceScope.${m.scope}`) ? t(`maintenanceScope.${m.scope}`) : m.scope)))].join(', ')}</span>
              </Banner>
            ) : null}
          </div>

          <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1520px] flex-1 px-4 py-5 focus:outline-none sm:px-6 lg:py-6">
            <PageTransition pathname={pathname}>{children}</PageTransition>
          </main>
          <footer className="px-4 pb-4 pt-2 text-2xs text-faint sm:px-6">{t('footer')}</footer>
        </ShellFrame>

        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent side="start" title={tn('main')} hideHeader className="w-[min(19rem,88vw)] lg:hidden">
            <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-4">
              <span className="flex items-center gap-2.5">
                <BrandMark className="size-7" />
                <Wordmark />
              </span>
            </div>
            {tenantScope ? (
              <div className="border-b border-border-subtle p-2.5">
                <ScopeSwitcher enabled={tenantScope} />
              </div>
            ) : null}
            <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-2.5">
              <NavList groups={groups} counts={counts} onNavigate={() => setMobileOpen(false)} layoutId="nav-active-mobile" />
            </div>
            {tenantScope ? (
              <div className="border-t border-border-subtle px-2.5 py-2">
                <LiveIndicator status={live} />
              </div>
            ) : null}
          </SheetContent>
        </Sheet>
        <GlobalPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      </ShellProvider>
    </MotionConfig>
  );
}

/**
 * Subtle enter transition on route change. Uses the Web Animations API on a stable element (no keyed
 * remount, no lingering transform that would trap `position: fixed` children) and is skipped entirely
 * when the user prefers reduced motion.
 */
function PageTransition({ pathname, children }: { pathname: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const anim = el.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    return () => anim.cancel();
  }, [pathname]);
  return <div ref={ref}>{children}</div>;
}

function ShellFrame({ sidebar, skipLabel, children }: { sidebar: (collapsed: boolean, setCollapsed: (v: boolean) => void) => ReactNode; skipLabel: string; children: ReactNode }) {
  const { collapsed, setCollapsed } = useShell();
  return (
    <div className="flex min-h-dvh">
      <a href="#main" className="sr-only z-[100] rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:start-2 focus:top-2">
        {skipLabel}
      </a>
      {sidebar(collapsed, setCollapsed)}
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}

'use client';
import { useCallback, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Dialog as D } from 'radix-ui';
import { BellRing, Eye, FlaskConical, Languages, LogOut, Menu, Monitor, Moon, Radio, Siren, Sun, X } from 'lucide-react';
import { visibleNav, type NavGroup } from '@/lib/nav';
import { isMockMode } from '@/lib/env';
import { api } from '@/lib/api/client';
import { useLiveUpdates, type LiveAlert } from '@/lib/realtime';
import { useNames } from '@/lib/api/hooks';
import { enablePush, pushSupported } from '@/lib/push';
import { setLocale } from '@/i18n/actions';
import { endViewAs, signOut, switchTenant } from '@/app/actions';
import { localized, cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useMe } from '@/components/common/me-context';
import { NAV_ICONS } from './icons';

function NavList({ groups, onNavigate }: { groups: NavGroup[]; onNavigate?: () => void }) {
  const t = useTranslations('nav');
  const pathname = usePathname();
  const isActive = (href: string) => pathname === href || (href !== '/admin' && href !== '/dealer' && href !== '/tech' && pathname.startsWith(`${href}/`));
  return (
    <nav aria-label={t('main')} className="grid gap-5">
      {groups.map((g) => (
        <div key={g.key}>
          <p className="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t(`groups.${g.key}`)}</p>
          <ul className="grid gap-0.5">
            {g.items.map((item) => {
              const Icon = NAV_ICONS[item.icon];
              const active = isActive(item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex min-h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors',
                      active ? 'bg-accent font-medium text-primary' : 'text-foreground/80 hover:bg-surface-2 hover:text-foreground',
                    )}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{t(`items.${item.key}`)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2 px-3 font-semibold tracking-tight">
      <span aria-hidden className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
        <Eye className="size-4" />
      </span>
      <span>
        Watch<span className="text-primary">MAN</span>
      </span>
    </Link>
  );
}

function LiveIndicator({ status }: { status: ReturnType<typeof useLiveUpdates> }) {
  const t = useTranslations('shell.live');
  const tone = status === 'live' ? 'bg-success' : status === 'polling' ? 'bg-warning' : status === 'offline' ? 'bg-destructive' : 'bg-muted-foreground';
  return (
    <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex" role="status" aria-live="polite">
      <span aria-hidden className={cn('size-2 rounded-full', tone)} />
      {t(status)}
    </span>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const t = useTranslations('shell');
  const tn = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const { me, can, readOnly, activeTenant } = useMe();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const groups = visibleNav(me.permissions);
  const hasTenantScope = can('dashboard:view');
  const names = useNames(hasTenantScope);

  const emergency = useQuery({
    queryKey: ['emergency', 'active'],
    queryFn: () => api.emergencies(),
    enabled: can('emergency:read') && hasTenantScope,
    refetchInterval: 30_000,
  });

  const onAlert = useCallback(
    (a: LiveAlert) => {
      const fn = a.severity === 'critical' || a.severity === 'high' ? toast.error : toast.info;
      fn(localized(a.title, locale), {
        description: names.camera(a.camera_id),
        action: { label: t('view'), onClick: () => router.push(`/alerts/${a.id}`) },
      });
    },
    [locale, router, t, names],
  );
  const live = useLiveUpdates(hasTenantScope ? me.active_tenant_id : null, onAlert, can('alerts:read'));

  const changeLocale = (next: string) =>
    startTransition(async () => {
      await setLocale(next);
      router.refresh();
    });

  const activeEmergencies = emergency.data?.items ?? [];

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
      <a href="#main" className="sr-only z-[60] rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:start-2 focus:top-2">
        {t('skipToContent')}
      </a>

      <div className="hidden border-e bg-surface lg:block">
        <aside className="sticky top-0 flex h-dvh flex-col gap-6 overflow-y-auto py-4">
          <Brand />
          <div className="px-2">
            <NavList groups={groups} />
          </div>
        </aside>
      </div>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-40 flex h-14 items-center gap-2 border-b bg-surface/95 px-3 backdrop-blur sm:px-4">
          <D.Root open={mobileOpen} onOpenChange={setMobileOpen}>
            <D.Trigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label={t('openMenu')}>
                <Menu aria-hidden />
              </Button>
            </D.Trigger>
            <D.Portal>
              <D.Overlay className="fixed inset-0 z-50 bg-black/40 lg:hidden" />
              <D.Content className="fixed inset-y-0 start-0 z-50 flex w-[min(18rem,85vw)] flex-col gap-4 overflow-y-auto bg-surface py-4 shadow-pop lg:hidden">
                <D.Title className="sr-only">{tn('main')}</D.Title>
                <D.Description className="sr-only">{tn('main')}</D.Description>
                <div className="flex items-center justify-between pe-2">
                  <Brand />
                  <D.Close asChild>
                    <Button variant="ghost" size="icon" aria-label={t('closeMenu')}>
                      <X aria-hidden />
                    </Button>
                  </D.Close>
                </div>
                <div className="px-2">
                  <NavList groups={groups} onNavigate={() => setMobileOpen(false)} />
                </div>
              </D.Content>
            </D.Portal>
          </D.Root>

          <div className="lg:hidden">
            <span className="font-semibold">
              Watch<span className="text-primary">MAN</span>
            </span>
          </div>

          {me.tenants.length > 1 && !readOnly ? (
            <div className="hidden min-w-0 max-w-56 sm:block">
              <label htmlFor="tenant-switch" className="sr-only">
                {t('tenant')}
              </label>
              <Select
                id="tenant-switch"
                value={me.active_tenant_id ?? ''}
                onChange={(e) =>
                  startTransition(async () => {
                    await switchTenant(e.target.value);
                    router.refresh();
                  })
                }
                className="h-9"
              >
                {me.tenants.map((tn2) => (
                  <option key={tn2.id} value={tn2.id}>
                    {tn2.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : activeTenant ? (
            <span className="hidden truncate text-sm font-medium sm:inline">{activeTenant.name}</span>
          ) : null}

          <div className="ms-auto flex items-center gap-1 sm:gap-2">
            {hasTenantScope ? <LiveIndicator status={live} /> : null}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => changeLocale(locale === 'en' ? 'ta' : 'en')}
              disabled={pending}
              data-testid="locale-toggle"
            >
              <Languages aria-hidden />
              <span className="sr-only">{t('switchLanguage')}: </span>
              <span lang={locale === 'en' ? 'ta' : 'en'}>{locale === 'en' ? 'தமிழ்' : 'English'}</span>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label={t('theme.label')}>
                  {theme === 'dark' ? <Moon aria-hidden /> : theme === 'light' ? <Sun aria-hidden /> : <Monitor aria-hidden />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setTheme('light')}>
                  <Sun aria-hidden /> {t('theme.light')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTheme('dark')}>
                  <Moon aria-hidden /> {t('theme.dark')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTheme('system')}>
                  <Monitor aria-hidden /> {t('theme.system')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="max-w-40" data-testid="account-menu">
                  <span aria-hidden className="grid size-6 place-items-center rounded-full bg-accent text-xs font-semibold text-primary">
                    {me.user.full_name.slice(0, 1)}
                  </span>
                  <span className="sr-only">{t('account')}: </span>
                  <span className="sr-only sm:not-sr-only sm:truncate">{me.user.full_name}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>
                  <span className="block truncate text-sm text-foreground">{me.user.full_name}</span>
                  <span className="block truncate font-normal">{me.roles.map((r) => t(`roles.${r}`)).join(', ')}</span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {pushSupported() ? (
                  <DropdownMenuItem
                    onSelect={async () => {
                      const r = await enablePush(me.user.locale).catch(() => 'denied' as const);
                      (r === 'granted' ? toast.success : toast.info)(t(`push.${r}`));
                    }}
                  >
                    <BellRing aria-hidden /> {t('push.enable')}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={() => startTransition(() => signOut())} data-testid="sign-out">
                  <LogOut aria-hidden /> {t('signOut')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <div aria-live="polite">
          {isMockMode ? (
            <div className="flex items-center gap-2 border-b bg-warning-bg px-4 py-1.5 text-xs text-warning">
              <FlaskConical className="size-3.5" aria-hidden />
              {t('mockMode')}
            </div>
          ) : null}
          {me.view_as ? (
            <div className="flex flex-wrap items-center gap-2 border-b bg-sev-info/10 px-4 py-2 text-sm text-sev-info" data-testid="view-as-banner">
              <Eye className="size-4" aria-hidden />
              <span>{t('viewAs.banner', { tenant: me.view_as.tenant_name })}</span>
              <form action={endViewAs} className="ms-auto">
                <Button type="submit" size="sm" variant="outline">
                  {t('viewAs.end')}
                </Button>
              </form>
            </div>
          ) : null}
          {activeEmergencies.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 border-b bg-destructive px-4 py-2 text-sm text-destructive-foreground" role="alert" data-testid="emergency-banner">
              <Siren className="size-4 animate-pulse" aria-hidden />
              <span className="font-medium">{t('emergencyActive', { count: activeEmergencies.length })}</span>
              <span className="hidden sm:inline">· {activeEmergencies.map((e) => t(`emergencyAction.${e.action}`)).join(', ')}</span>
              <Link href="/emergency" className="ms-auto underline underline-offset-2">
                {t('manage')}
              </Link>
            </div>
          ) : null}
        </div>

        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-5 focus:outline-none sm:px-6 lg:py-6">
          {children}
        </main>
        <footer className="flex items-center gap-2 border-t px-4 py-3 text-xs text-muted-foreground sm:px-6">
          <Radio className="size-3" aria-hidden />
          {t('footer')}
        </footer>
      </div>
    </div>
  );
}

'use client';
import { useMemo, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { useQuery } from '@tanstack/react-query';
import { Cctv, Languages, LogOut, MapPin, Monitor, Moon, PanelLeft, Sun, SwatchBook } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useCameras, useSites } from '@/lib/api/hooks';
import { isMockMode } from '@/lib/env';
import { visibleAccountNav, visibleNav } from '@/lib/nav';
import { localized } from '@/lib/utils';
import { setLocale } from '@/i18n/actions';
import { signOut } from '@/app/actions';
import { useMe } from '@/components/common/me-context';
import { CommandPalette, type CommandGroup } from '@/components/ds/command-palette';
import { SEVERITY_META, asSeverity } from '@/components/wm/severity';
import { NAV_ICONS } from './icons';
import { useShell } from './shell-context';

/** App-wide ⌘K: pages (role-aware), open alerts, cameras, sites, and quick actions. */
export function GlobalPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('palette');
  const tn = useTranslations('nav');
  const ts = useTranslations('shell');
  const locale = useLocale();
  const router = useRouter();
  const { setTheme } = useTheme();
  const { me, can } = useMe();
  const { collapsed, setCollapsed } = useShell();
  const [, start] = useTransition();
  const tenantScope = can('dashboard:view');
  const sites = useSites(tenantScope && open);
  const cams = useCameras(undefined, tenantScope && open);
  const alerts = useQuery({ queryKey: ['alerts', { status: 'open', palette: true }], queryFn: () => api.alerts({ status: 'open', limit: 25 }), enabled: open && can('alerts:read') && tenantScope, staleTime: 15_000 });

  const groups = useMemo<CommandGroup[]>(() => {
    const go = (href: string) => () => router.push(href);
    const siteName = (id: string | null | undefined) => sites.data?.find((s) => s.id === id)?.name ?? '';
    const nav = visibleNav(me.permissions).flatMap((g) =>
      g.items.map((i) => {
        const Icon = NAV_ICONS[i.icon];
        return { id: i.href, label: tn(`items.${i.key}`), hint: tn(`groups.${g.key}`), icon: <Icon />, onSelect: go(i.href) };
      }),
    );
    const account = visibleAccountNav(me.permissions).map((i) => {
      const Icon = NAV_ICONS[i.icon];
      return { id: i.href, label: tn(`account.${i.key}`), hint: tn('groups.account'), icon: <Icon />, onSelect: go(i.href) };
    });
    return [
      { id: 'nav', heading: t('groups.navigate'), items: [...nav, ...account] },
      {
        id: 'alerts',
        heading: t('groups.alerts'),
        items: (alerts.data?.items ?? []).map((a) => {
          const Icon = SEVERITY_META[asSeverity(a.severity)].icon;
          return {
            id: a.id ?? '',
            label: localized(a.title, locale),
            hint: [siteName(a.site_id), cams.data?.find((c) => c.id === a.camera_id)?.name].filter(Boolean).join(' · '),
            icon: <Icon className={SEVERITY_META[asSeverity(a.severity)].text} />,
            keywords: [a.severity ?? '', a.rule_id ?? ''],
            onSelect: go(`/alerts/${a.id}`),
          };
        }),
      },
      {
        id: 'cameras',
        heading: t('groups.cameras'),
        items: can('cameras:read') ? (cams.data ?? []).map((c) => ({ id: c.id ?? '', label: c.name ?? '', hint: siteName(c.site_id), icon: <Cctv />, keywords: [c.status ?? '', c.kind ?? ''], onSelect: go(`/cameras/${c.id}`) })) : [],
      },
      {
        id: 'sites',
        heading: t('groups.sites'),
        items: can('sites:read') ? (sites.data ?? []).map((s) => ({ id: s.id ?? '', label: s.name ?? '', hint: s.code ?? '', icon: <MapPin />, onSelect: go(`/sites/${s.id}`) })) : [],
      },
      {
        id: 'actions',
        heading: t('groups.actions'),
        items: [
          { id: 'theme-dark', label: t('themeDark'), icon: <Moon />, keywords: ['theme', 'dark', 'night'], onSelect: () => setTheme('dark') },
          { id: 'theme-light', label: t('themeLight'), icon: <Sun />, keywords: ['theme', 'light', 'day'], onSelect: () => setTheme('light') },
          { id: 'theme-system', label: t('themeSystem'), icon: <Monitor />, keywords: ['theme', 'system', 'auto'], onSelect: () => setTheme('system') },
          {
            id: 'lang',
            label: locale === 'en' ? t('langTamil') : t('langEnglish'),
            icon: <Languages />,
            keywords: ['language', 'tamil', 'english', 'தமிழ்', 'மொழி'],
            onSelect: () =>
              start(async () => {
                await setLocale(locale === 'en' ? 'ta' : 'en');
                router.refresh();
              }),
          },
          { id: 'sidebar', label: collapsed ? ts('expandSidebar') : ts('collapseSidebar'), icon: <PanelLeft />, keywords: ['sidebar', 'menu'], onSelect: () => setCollapsed(!collapsed) },
          ...(isMockMode || can('admin:overview') ? [{ id: 'styleguide', label: t('styleguide'), icon: <SwatchBook />, keywords: ['design', 'components', 'tokens'], onSelect: go('/styleguide') }] : []),
          { id: 'signout', label: ts('signOut'), icon: <LogOut />, keywords: ['logout', 'exit'], onSelect: () => start(() => signOut()) },
        ],
      },
    ];
  }, [alerts.data, cams.data, sites.data, me.permissions, can, collapsed, locale, router, setCollapsed, setTheme, t, tn, ts]);

  return (
    <CommandPalette
      open={open}
      onOpenChange={onOpenChange}
      groups={groups}
      label={t('label')}
      placeholder={t('placeholder')}
      emptyText={t('empty')}
      footer={{ navigate: t('hintNavigate'), select: t('hintSelect'), close: t('hintClose') }}
      loading={alerts.isFetching}
    />
  );
}

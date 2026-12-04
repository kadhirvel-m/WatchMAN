'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { motion } from 'motion/react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { NavGroup } from '@/lib/nav';
import { IconButton } from '@/components/ds/button';
import { Tooltip } from '@/components/ds/tooltip';
import { NAV_ICONS } from './icons';
import { BrandMark, Wordmark } from './brand';

export function isActivePath(pathname: string, href: string): boolean {
  return pathname === href || (href !== '/admin' && href !== '/dealer' && href !== '/tech' && pathname.startsWith(`${href}/`));
}

/** The single nav href to highlight: the longest one matching the path (e.g. /admin/ai/cost, not /admin/ai). */
export function activeHref(pathname: string, hrefs: readonly string[]): string | null {
  return hrefs.filter((h) => isActivePath(pathname, h)).sort((a, b) => b.length - a.length)[0] ?? null;
}

export function NavList({ groups, collapsed, counts, onNavigate, layoutId }: { groups: NavGroup[]; collapsed?: boolean; counts?: Record<string, number>; onNavigate?: () => void; layoutId: string }) {
  const t = useTranslations('nav');
  const pathname = usePathname();
  const current = activeHref(pathname, groups.flatMap((g) => g.items.map((i) => i.href)));
  return (
    <nav aria-label={t('main')} className={cn('grid', collapsed ? 'gap-3' : 'gap-5')}>
      {groups.map((g, gi) => (
        <div key={g.key}>
          {collapsed ? gi > 0 ? <div aria-hidden className="mx-auto mb-3 h-px w-6 bg-border" /> : null : <p className="eyebrow mb-1.5 px-2.5">{t(`groups.${g.key}`)}</p>}
          <ul className="grid gap-px">
            {g.items.map((item) => {
              const Icon = NAV_ICONS[item.icon];
              const active = item.href === current;
              const count = counts?.[item.href] ?? 0;
              const link = (
                <Link
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  aria-label={collapsed ? t(`items.${item.key}`) : undefined}
                  className={cn(
                    'group/nav relative flex min-h-8 items-center gap-2.5 rounded-md py-1 text-[13px] leading-snug outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring pointer-coarse:min-h-10',
                    collapsed ? 'h-8 w-9 justify-center py-0' : 'px-2.5',
                    active ? 'font-medium text-foreground' : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground',
                  )}
                >
                  {active ? <motion.span layoutId={layoutId} aria-hidden className="absolute inset-0 rounded-md bg-surface-3 ring-1 ring-inset ring-border" transition={{ type: 'spring', stiffness: 520, damping: 42 }} /> : null}
                  {active ? <span aria-hidden className="absolute inset-y-1.5 start-0 w-0.5 rounded-full bg-primary" /> : null}
                  <Icon className={cn('relative size-4 shrink-0', active ? 'text-primary' : 'text-faint group-hover/nav:text-muted-foreground')} aria-hidden />
                  {collapsed ? null : <span className="relative line-clamp-2 min-w-0 flex-1 break-words">{t(`items.${item.key}`)}</span>}
                  {count > 0 ? (
                    collapsed ? (
                      <span aria-hidden className="absolute end-1 top-1 size-1.5 rounded-full bg-sev-critical" />
                    ) : (
                      <span aria-hidden className="tabular relative rounded-full bg-sev-critical-bg px-1.5 text-2xs font-semibold leading-4 text-sev-critical">
                        {count}
                      </span>
                    )
                  ) : null}
                </Link>
              );
              return (
                <li key={item.href} className={collapsed ? 'flex justify-center' : undefined}>
                  {collapsed ? (
                    <Tooltip content={t(`items.${item.key}`)} side="right">
                      {link}
                    </Tooltip>
                  ) : (
                    link
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function Sidebar({ groups, collapsed, onCollapsedChange, counts, header, footer }: { groups: NavGroup[]; collapsed: boolean; onCollapsedChange: (v: boolean) => void; counts?: Record<string, number>; header?: React.ReactNode; footer?: React.ReactNode }) {
  const t = useTranslations('shell');
  return (
    <aside data-collapsed={collapsed} className={cn('sticky top-0 hidden h-dvh shrink-0 flex-col border-e border-border bg-surface transition-[width] duration-200 ease-out lg:flex', collapsed ? 'w-[60px]' : 'w-[244px]')}>
      <div className={cn('flex h-14 shrink-0 items-center border-b border-border-subtle', collapsed ? 'justify-center' : 'gap-2.5 px-4')}>
        <Link href="/" className="flex items-center gap-2.5 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" aria-label="WatchMAN">
          <BrandMark className="size-7" />
          {collapsed ? null : <Wordmark />}
        </Link>
      </div>
      {header ? <div className={cn('shrink-0 border-b border-border-subtle', collapsed ? 'flex justify-center py-2' : 'p-2.5')}>{header}</div> : null}
      <div className={cn('scrollbar-thin min-h-0 flex-1 overflow-y-auto py-3', collapsed ? 'px-0' : 'px-2.5')}>
        <NavList groups={groups} collapsed={collapsed} counts={counts} layoutId="nav-active-desktop" />
      </div>
      <div className={cn('flex shrink-0 items-center border-t border-border-subtle py-2', collapsed ? 'flex-col gap-1 px-0' : 'justify-between gap-2 px-2.5')}>
        {footer}
        <IconButton label={collapsed ? t('expandSidebar') : t('collapseSidebar')} size="sm" side="right" onClick={() => onCollapsedChange(!collapsed)} aria-expanded={!collapsed}>
          {collapsed ? <PanelLeftOpen aria-hidden className="rtl:rotate-180" /> : <PanelLeftClose aria-hidden className="rtl:rotate-180" />}
        </IconButton>
      </div>
    </aside>
  );
}

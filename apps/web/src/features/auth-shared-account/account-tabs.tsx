'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Bell, ShieldCheck, UserRound } from 'lucide-react';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/account', key: 'profile', icon: UserRound },
  { href: '/account/security', key: 'sessionsDevices', icon: ShieldCheck },
  { href: '/account/notifications', key: 'myNotificationPrefs', icon: Bell },
] as const;

/** Sub-navigation shared by the three personal account screens. */
export function AccountTabs() {
  const t = useTranslations('screens');
  const ta = useTranslations('account');
  const path = usePathname();
  return (
    <nav aria-label={ta('tabs')} className="-mx-1 mb-5 overflow-x-auto px-1">
      <ul className="flex min-w-max gap-1 border-b border-border">
        {TABS.map((tab) => {
          const active = path === tab.href;
          const Icon = tab.icon;
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  '-mb-px inline-flex h-10 items-center gap-2 border-b-2 px-3 text-[13px] font-medium outline-none transition-colors focus-visible:bg-surface-2',
                  active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon className="size-4" aria-hidden />
                {t(tab.key)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

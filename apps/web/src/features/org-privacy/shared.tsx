'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { StatusBadge, useEnumLabel, type Tone } from '@/features/org-shared/ui';

export const REQUEST_TYPES = ['access', 'export', 'correction', 'erasure', 'withdraw_consent', 'nomination', 'grievance'] as const;
export const CHANNELS = ['web', 'mobile', 'whatsapp', 'email', 'paper', 'phone'] as const;
export const SUBJECTS = ['visitor', 'staff', 'user', 'contact'] as const;
export const STATUS_TONES: Record<string, Tone> = { received: 'info', verified: 'warning', completed: 'success', rejected: 'neutral' };
/** DPDP Rules: respond within 30 days (we flag 7 days before). */
export const RESPONSE_DAYS = 30;

export function RequestStatus({ status }: { status: string | null | undefined }) {
  const label = useEnumLabel('dataRequests.status');
  return <StatusBadge value={status} tones={STATUS_TONES} label={label} />;
}
export const isOpen = (s: string | null | undefined) => s === 'received' || s === 'verified';

export function PrivacyNav() {
  const t = useTranslations('dataRequests.nav');
  const path = usePathname();
  const items = [
    { href: '/privacy', label: t('requests') },
    { href: '/privacy/signage', label: t('signage') },
    { href: '/privacy/register', label: t('register') },
    { href: '/legal-holds', label: t('holds') },
  ];
  return (
    <nav aria-label={t('label')} className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto border-b border-border-subtle px-1">
      {items.map((i) => {
        const active = i.href === '/privacy' ? path === '/privacy' : path.startsWith(i.href);
        return (
          <Link key={i.href} href={i.href} aria-current={active ? 'page' : undefined} className={cn('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-ring', active ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}

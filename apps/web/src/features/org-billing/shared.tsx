'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { StatusBadge, useEnumLabel, type Tone } from '@/features/org-shared/ui';

export const INVOICE_TONES: Record<string, Tone> = { paid: 'success', partially_paid: 'warning', issued: 'info', overdue: 'danger', void: 'neutral', draft: 'outline' };
export const PAYMENT_TONES: Record<string, Tone> = { captured: 'success', authorized: 'info', pending: 'info', failed: 'danger', refunded: 'neutral', partially_refunded: 'warning' };

export function InvoiceBadge({ status }: { status: string | null | undefined }) {
  const label = useEnumLabel('invoices.status');
  return <StatusBadge value={status} tones={INVOICE_TONES} label={label} />;
}
export function PaymentBadge({ status }: { status: string | null | undefined }) {
  const label = useEnumLabel('payments.status');
  return <StatusBadge value={status} tones={PAYMENT_TONES} label={label} />;
}

/** Invoices that can still be paid (issued, overdue or part-paid). */
export const isPayable = (status: string | null | undefined) => status === 'issued' || status === 'overdue' || status === 'partially_paid';
export const balanceOf = (i: { total_paise?: number | null; amount_paid_paise?: number | null }) => Math.max(0, (i.total_paise ?? 0) - (i.amount_paid_paise ?? 0));

/** Section tabs shared by the billing screens. */
export function BillingNav() {
  const t = useTranslations('billingV2.nav');
  const path = usePathname();
  const { can } = useMe();
  const items = [
    { href: '/billing', label: t('overview') },
    { href: '/billing/invoices', label: t('invoices') },
    { href: '/billing/payments', label: t('payments') },
    ...(can('billing:retention') ? [{ href: '/billing/plan', label: t('plan') }] : []),
    { href: '/billing/retention', label: t('retention') },
  ];
  return (
    <nav aria-label={t('label')} className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto border-b border-border-subtle px-1">
      {items.map((i) => {
        const active = i.href === '/billing' ? path === '/billing' : path.startsWith(i.href);
        return (
          <Link
            key={i.href}
            href={i.href}
            aria-current={active ? 'page' : undefined}
            className={cn('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-ring', active ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
          >
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}

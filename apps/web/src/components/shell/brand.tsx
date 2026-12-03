import { cn } from '@/lib/utils';

/** WatchMAN mark: an aperture/eye inside a shield-cornered tile, teal with a gold iris. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('size-8 shrink-0', className)} aria-hidden focusable="false">
      <rect width="32" height="32" rx="8" fill="var(--primary)" />
      <path d="M5.5 16c2.6-4.6 6.2-7 10.5-7s7.900 2.400 10.500 7c-2.600 4.600-6.200 7-10.500 7s-7.900-2.400-10.500-7Z" fill="none" stroke="var(--primary-foreground)" strokeWidth="2" strokeLinejoin="round" />
      <circle cx="16" cy="16" r="4.200" fill="var(--gold-solid)" />
      <circle cx="16" cy="16" r="1.700" fill="var(--primary-foreground)" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('text-[15px] font-semibold tracking-tight', className)}>
      Watch<span className="text-primary">MAN</span>
    </span>
  );
}

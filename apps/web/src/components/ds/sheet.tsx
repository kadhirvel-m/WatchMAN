'use client';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { Dialog as D } from 'radix-ui';
import { Drawer as V } from 'vaul';
import { useTranslations } from 'next-intl';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { IconButton } from './button';

export const Sheet = D.Root;
export const SheetTrigger = D.Trigger;
export const SheetClose = D.Close;

/** Side panel (navigation drawer, detail inspector). */
export const SheetContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof D.Content> & { side?: 'start' | 'end'; title: string; description?: string; hideHeader?: boolean }>(
  function SheetContent({ className, children, side = 'end', title, description, hideHeader, ...props }, ref) {
    const t = useTranslations('ds');
    return (
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-[60] animate-fade bg-overlay backdrop-blur-[2px]" />
        <D.Content
          ref={ref}
          className={cn(
            'fixed inset-y-0 z-[61] flex w-[min(24rem,88vw)] flex-col border-border-strong bg-surface shadow-pop outline-none',
            side === 'start' ? 'start-0 animate-slide-start border-e' : 'end-0 animate-slide-end border-s',
            className,
          )}
          {...props}
        >
          <div className={cn('flex items-start justify-between gap-3 border-b border-border px-4 py-3', hideHeader && 'sr-only')}>
            <div className="grid gap-0.5">
              <D.Title className="text-sm font-semibold">{title}</D.Title>
              <D.Description className={cn('text-xs text-muted-foreground', !description && 'sr-only')}>{description ?? title}</D.Description>
            </div>
            <D.Close asChild>
              <IconButton label={t('close')} size="sm" tooltip={false}>
                <X aria-hidden />
              </IconButton>
            </D.Close>
          </div>
          {/* The panel is a fixed-height column: its body scrolls, the header stays put. */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">{children}</div>
        </D.Content>
      </D.Portal>
    );
  },
);

/** Padded body for SheetContent content (forms, details). */
export function SheetBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('min-h-0 flex-1 p-4', className)}>{children}</div>;
}

/** Bottom drawer for touch (vaul): drag to dismiss, snap, safe-area aware. */
export function Drawer({ open, onOpenChange, trigger, title, description, children }: { open?: boolean; onOpenChange?: (o: boolean) => void; trigger?: ReactNode; title: string; description?: string; children: ReactNode }) {
  return (
    <V.Root {...(open !== undefined ? { open } : {})} {...(onOpenChange ? { onOpenChange } : {})}>
      {trigger ? <V.Trigger asChild>{trigger}</V.Trigger> : null}
      <V.Portal>
        <V.Overlay className="fixed inset-0 z-[60] bg-overlay" />
        <V.Content className="fixed inset-x-0 bottom-0 z-[61] flex max-h-[88dvh] flex-col rounded-t-2xl border-t border-border-strong bg-surface pb-[env(safe-area-inset-bottom)] shadow-pop outline-none">
          <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-border-strong" />
          <div className="grid gap-0.5 px-4 pb-2 pt-3">
            <V.Title className="text-sm font-semibold">{title}</V.Title>
            <V.Description className={cn('text-xs text-muted-foreground', !description && 'sr-only')}>{description ?? title}</V.Description>
          </div>
          <div className="scrollbar-thin overflow-y-auto px-4 pb-4">{children}</div>
        </V.Content>
      </V.Portal>
    </V.Root>
  );
}

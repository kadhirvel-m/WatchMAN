'use client';
import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { Popover as P } from 'radix-ui';
import { cn } from '@/lib/utils';

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;
export const PopoverAnchor = P.Anchor;
export const PopoverClose = P.Close;

export const PopoverContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof P.Content>>(function PopoverContent(
  { className, sideOffset = 6, align = 'start', collisionPadding = 8, ...props },
  ref,
) {
  return (
    <P.Portal>
      <P.Content
        ref={ref}
        sideOffset={sideOffset}
        align={align}
        collisionPadding={collisionPadding}
        className={cn('z-[70] w-72 max-w-[calc(100vw-1rem)] animate-pop rounded-xl border border-border-strong bg-surface-2 p-3 text-[13px] shadow-pop outline-none', className)}
        {...props}
      />
    </P.Portal>
  );
});

'use client';
import type { ReactNode } from 'react';
import { Tooltip as T } from 'radix-ui';
import { Kbd } from './kbd';

export const TooltipProvider = T.Provider;

/** Hover/focus hint. Wrap exactly one focusable element. */
export function Tooltip({
  content,
  shortcut,
  children,
  side = 'top',
  align = 'center',
}: {
  content: ReactNode;
  shortcut?: string | undefined;
  children: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right' | undefined;
  align?: 'start' | 'center' | 'end';
}) {
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className="z-[80] flex max-w-64 animate-pop items-center gap-2 rounded-md border border-border-strong bg-surface-3 px-2 py-1 text-xs text-foreground shadow-raised"
        >
          {content}
          {shortcut ? <Kbd>{shortcut}</Kbd> : null}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}

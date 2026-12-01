'use client';
import type { ComponentPropsWithoutRef } from 'react';
import { DropdownMenu as M } from 'radix-ui';
import { cn } from '@/lib/utils';

export const DropdownMenu = M.Root;
export const DropdownMenuTrigger = M.Trigger;
export const DropdownMenuGroup = M.Group;
export function DropdownMenuContent({ className, ...props }: ComponentPropsWithoutRef<typeof M.Content>) {
  return (
    <M.Portal>
      <M.Content sideOffset={6} className={cn('z-50 min-w-48 rounded-lg border bg-surface p-1 shadow-pop data-[state=open]:animate-enter', className)} {...props} />
    </M.Portal>
  );
}
export function DropdownMenuItem({ className, ...props }: ComponentPropsWithoutRef<typeof M.Item>) {
  return (
    <M.Item
      className={cn('flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-md px-2 text-sm outline-none data-[highlighted]:bg-surface-2 data-[disabled]:opacity-50 [&_svg]:size-4', className)}
      {...props}
    />
  );
}
export function DropdownMenuLabel({ className, ...props }: ComponentPropsWithoutRef<typeof M.Label>) {
  return <M.Label className={cn('px-2 py-1.5 text-xs font-semibold text-muted-foreground', className)} {...props} />;
}
export function DropdownMenuSeparator({ className, ...props }: ComponentPropsWithoutRef<typeof M.Separator>) {
  return <M.Separator className={cn('my-1 h-px bg-border', className)} {...props} />;
}

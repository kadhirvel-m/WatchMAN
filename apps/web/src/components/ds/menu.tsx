'use client';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { ContextMenu as C, DropdownMenu as D } from 'radix-ui';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Kbd } from './kbd';

const content = 'z-[70] min-w-48 max-w-[calc(100vw-1rem)] animate-pop overflow-hidden rounded-lg border border-border-strong bg-surface-2 p-1 text-[13px] shadow-pop outline-none';
const item =
  'relative flex min-h-8 cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-surface-3 pointer-coarse:min-h-10 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground';
const danger = 'text-destructive data-[highlighted]:bg-destructive-muted [&_svg]:text-destructive';
const label = 'px-2 pb-1 pt-1.5 text-2xs font-semibold text-faint';
const separator = '-mx-1 my-1 h-px bg-border';

export const DropdownMenu = D.Root;
export const DropdownMenuTrigger = D.Trigger;
export const DropdownMenuGroup = D.Group;
export const DropdownMenuRadioGroup = D.RadioGroup;

export const DropdownMenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof D.Content> & { container?: HTMLElement | null | undefined }>(function DropdownMenuContent(
  { className, sideOffset = 6, align = 'end', collisionPadding = 8, container, ...props },
  ref,
) {
  return (
    <D.Portal container={container ?? undefined}>
      <D.Content ref={ref} sideOffset={sideOffset} align={align} collisionPadding={collisionPadding} className={cn(content, className)} {...props} />
    </D.Portal>
  );
});

interface ItemExtras {
  destructive?: boolean;
  shortcut?: string;
  icon?: ReactNode;
}

export const DropdownMenuItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof D.Item> & ItemExtras>(function DropdownMenuItem(
  { className, destructive, shortcut, icon, children, ...props },
  ref,
) {
  return (
    <D.Item ref={ref} className={cn(item, destructive && danger, className)} {...props}>
      {icon}
      <span className="min-w-0 flex-1">{children}</span>
      {shortcut ? <Kbd>{shortcut}</Kbd> : null}
    </D.Item>
  );
});

export const DropdownMenuCheckboxItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof D.CheckboxItem>>(function DropdownMenuCheckboxItem(
  { className, children, ...props },
  ref,
) {
  return (
    <D.CheckboxItem ref={ref} className={cn(item, 'ps-7', className)} {...props}>
      <D.ItemIndicator className="absolute start-2 flex">
        <Check className="!size-3.5 !text-primary" aria-hidden />
      </D.ItemIndicator>
      {children}
    </D.CheckboxItem>
  );
});

export const DropdownMenuRadioItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof D.RadioItem> & { icon?: ReactNode }>(function DropdownMenuRadioItem(
  { className, children, icon, ...props },
  ref,
) {
  return (
    <D.RadioItem ref={ref} className={cn(item, 'pe-7', className)} {...props}>
      {icon}
      <span className="min-w-0 flex-1">{children}</span>
      <D.ItemIndicator className="absolute end-2 flex">
        <Check className="!size-3.5 !text-primary" aria-hidden />
      </D.ItemIndicator>
    </D.RadioItem>
  );
});

export function DropdownMenuLabel({ className, ...props }: ComponentPropsWithoutRef<typeof D.Label>) {
  return <D.Label className={cn(label, className)} {...props} />;
}
export function DropdownMenuSeparator({ className, ...props }: ComponentPropsWithoutRef<typeof D.Separator>) {
  return <D.Separator className={cn(separator, className)} {...props} />;
}

export const ContextMenu = C.Root;
export const ContextMenuTrigger = C.Trigger;

export const ContextMenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof C.Content>>(function ContextMenuContent({ className, collisionPadding = 8, ...props }, ref) {
  return (
    <C.Portal>
      <C.Content ref={ref} collisionPadding={collisionPadding} className={cn(content, className)} {...props} />
    </C.Portal>
  );
});

export const ContextMenuItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof C.Item> & ItemExtras>(function ContextMenuItem(
  { className, destructive, shortcut, icon, children, ...props },
  ref,
) {
  return (
    <C.Item ref={ref} className={cn(item, destructive && danger, className)} {...props}>
      {icon}
      <span className="min-w-0 flex-1">{children}</span>
      {shortcut ? <Kbd>{shortcut}</Kbd> : null}
    </C.Item>
  );
});
export function ContextMenuLabel({ className, ...props }: ComponentPropsWithoutRef<typeof C.Label>) {
  return <C.Label className={cn(label, className)} {...props} />;
}
export function ContextMenuSeparator({ className, ...props }: ComponentPropsWithoutRef<typeof C.Separator>) {
  return <C.Separator className={cn(separator, className)} {...props} />;
}

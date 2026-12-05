'use client';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { Tabs as T, ToggleGroup as G } from 'radix-ui';
import { cn } from '@/lib/utils';

export const Tabs = T.Root;

export const TabsList = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof T.List>>(function TabsList({ className, ...props }, ref) {
  return <T.List ref={ref} className={cn('scrollbar-none flex items-center gap-4 overflow-x-auto border-b border-border', className)} {...props} />;
});

export const TabsTrigger = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof T.Trigger> & { count?: number }>(function TabsTrigger(
  { className, children, count, ...props },
  ref,
) {
  return (
    <T.Trigger
      ref={ref}
      className={cn(
        'relative -mb-px inline-flex h-9 shrink-0 items-center gap-1.5 border-b-2 border-transparent text-[13px] font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring data-[state=active]:border-primary data-[state=active]:text-foreground pointer-coarse:h-10 [&_svg]:size-4',
        className,
      )}
      {...props}
    >
      {children}
      {count !== undefined ? <span className="tabular rounded-full bg-surface-3 px-1.5 text-2xs text-muted-foreground">{count}</span> : null}
    </T.Trigger>
  );
});

export const TabsContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof T.Content>>(function TabsContent({ className, ...props }, ref) {
  return <T.Content ref={ref} className={cn('pt-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)} {...props} />;
});

export interface Segment<V extends string> {
  value: V;
  label: string;
  icon?: ReactNode;
  /** Icon-only segment: label becomes the accessible name. */
  iconOnly?: boolean;
}

/** Compact mutually-exclusive switch (range, layout, density). Always has exactly one value. */
export function SegmentedControl<V extends string>({
  value,
  onValueChange,
  options,
  label,
  size = 'md',
  className,
}: {
  value: V;
  onValueChange: (v: V) => void;
  options: readonly Segment<V>[];
  label: string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <G.Root
      type="single"
      value={value}
      onValueChange={(v) => {
        if (v) onValueChange(v as V);
      }}
      aria-label={label}
      className={cn('scrollbar-none inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-border bg-inset p-0.5', className)}
    >
      {options.map((o) => (
        <G.Item
          key={o.value}
          value={o.value}
          aria-label={o.iconOnly ? o.label : undefined}
          title={o.iconOnly ? o.label : undefined}
          className={cn(
            'tabular inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium text-muted-foreground outline-none transition-[background-color,color,box-shadow] duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-[state=on]:bg-surface-3 data-[state=on]:text-foreground data-[state=on]:shadow-card pointer-coarse:min-h-9 [&_svg]:size-3.5',
            size === 'sm' ? 'h-6 min-w-7 px-2' : 'h-7 min-w-8 px-2.5',
          )}
        >
          {o.icon}
          {o.iconOnly ? null : o.label}
        </G.Item>
      ))}
    </G.Root>
  );
}

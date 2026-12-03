'use client';
import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { Checkbox as C, RadioGroup as R, Slider as Sl, Switch as Sw } from 'radix-ui';
import { Check, Minus } from 'lucide-react';
import { cn } from '@/lib/utils';

export const Checkbox = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof C.Root>>(function Checkbox({ className, ...props }, ref) {
  return (
    <C.Root
      ref={ref}
      className={cn(
        'peer relative grid size-4 shrink-0 place-items-center rounded-[5px] border border-border-strong bg-inset outline-none transition-[background-color,border-color] duration-150 after:absolute after:-inset-2.5 hover:border-faint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary',
        className,
      )}
      {...props}
    >
      <C.Indicator className="text-primary-foreground">
        {props.checked === 'indeterminate' ? <Minus className="size-3" strokeWidth={3} aria-hidden /> : <Check className="size-3" strokeWidth={3} aria-hidden />}
      </C.Indicator>
    </C.Root>
  );
});

export const RadioGroup = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof R.Root>>(function RadioGroup({ className, ...props }, ref) {
  return <R.Root ref={ref} className={cn('grid gap-2', className)} {...props} />;
});

export const Radio = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof R.Item>>(function Radio({ className, ...props }, ref) {
  return (
    <R.Item
      ref={ref}
      className={cn(
        'relative grid size-4 shrink-0 place-items-center rounded-full border border-border-strong bg-inset outline-none transition-colors after:absolute after:-inset-2.5 hover:border-faint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 data-[state=checked]:border-primary',
        className,
      )}
      {...props}
    >
      <R.Indicator className="size-2 rounded-full bg-primary" />
    </R.Item>
  );
});

export const Switch = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof Sw.Root>>(function Switch({ className, ...props }, ref) {
  return (
    <Sw.Root
      ref={ref}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent bg-surface-3 outline-none ring-1 ring-inset ring-border-strong transition-colors duration-150 after:absolute after:-inset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 data-[state=checked]:bg-primary data-[state=checked]:ring-primary',
        className,
      )}
      {...props}
    >
      <Sw.Thumb className="block size-3.5 translate-x-[3px] rounded-full bg-foreground shadow-card transition-transform duration-150 ease-out data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-primary-foreground rtl:-translate-x-[3px]" />
    </Sw.Root>
  );
});

export const Slider = forwardRef<HTMLSpanElement, ComponentPropsWithoutRef<typeof Sl.Root> & { thumbLabel: string }>(function Slider(
  { className, thumbLabel, ...props },
  ref,
) {
  return (
    <Sl.Root ref={ref} className={cn('relative flex h-5 w-full touch-none select-none items-center', className)} {...props}>
      <Sl.Track className="relative h-1 grow rounded-full bg-surface-3">
        <Sl.Range className="absolute h-full rounded-full bg-primary" />
      </Sl.Track>
      {(props.value ?? props.defaultValue ?? [0]).map((_, i) => (
        <Sl.Thumb
          key={i}
          aria-label={thumbLabel}
          className="block size-4 rounded-full border-2 border-primary bg-surface shadow-raised outline-none transition-transform after:absolute after:-inset-3 hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
      ))}
    </Sl.Root>
  );
});

'use client';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Slot } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { Tooltip } from './tooltip';

export const buttonVariants = cva(
  'relative inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[13px] font-medium leading-none outline-none transition-[background-color,color,border-color,box-shadow,transform,opacity] duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0 pointer-coarse:min-h-10',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground shadow-card hover:bg-primary-hover',
        secondary: 'border border-border bg-surface-2 text-foreground shadow-card hover:border-border-strong hover:bg-surface-3',
        outline: 'border border-border-strong bg-transparent text-foreground hover:bg-surface-2',
        ghost: 'text-muted-foreground hover:bg-surface-2 hover:text-foreground data-[state=open]:bg-surface-2 data-[state=open]:text-foreground',
        destructive: 'bg-destructive text-destructive-foreground shadow-card hover:opacity-90',
        'destructive-outline': 'border border-destructive/40 text-destructive hover:bg-destructive-muted',
        gold: 'bg-gold-solid text-gold-foreground shadow-card hover:brightness-105',
        link: 'h-auto px-0 text-primary underline-offset-4 hover:underline',
      },
      size: {
        xs: 'h-7 px-2 text-xs [&_svg]:size-3.5',
        sm: 'h-8 px-2.5',
        md: 'h-9 px-3.5',
        lg: 'h-10 px-4 text-sm',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild, loading, disabled, children, type, ...props },
  ref,
) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp
      ref={ref}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={asChild ? undefined : disabled || loading}
      aria-busy={loading || undefined}
      type={asChild ? undefined : (type ?? 'button')}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {loading ? <span aria-hidden className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" /> : null}
          {children}
        </>
      )}
    </Comp>
  );
});

const iconSizes = { xs: 'size-7 [&_svg]:size-3.5', sm: 'size-8', md: 'size-9', lg: 'size-10 [&_svg]:size-5' } as const;

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'aria-label'> {
  /** Accessible name; also shown as the tooltip. */
  label: string;
  children: ReactNode;
  tooltip?: boolean;
  shortcut?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
}

/** Square icon-only button. The label is mandatory: it is the accessible name and the tooltip. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, children, tooltip = true, shortcut, side, size = 'md', variant = 'ghost', className, ...props },
  ref,
) {
  const btn = (
    <Button ref={ref} aria-label={label} variant={variant} size={size} className={cn('px-0', iconSizes[size ?? 'md'], className)} {...props}>
      {children}
    </Button>
  );
  return tooltip ? (
    <Tooltip content={label} shortcut={shortcut} side={side}>
      {btn}
    </Tooltip>
  ) : (
    btn
  );
});

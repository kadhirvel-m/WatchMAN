'use client';
import { forwardRef, useId, type InputHTMLAttributes, type LabelHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const base =
  'w-full rounded-md border border-input bg-inset text-[13px] text-foreground placeholder:text-faint outline-none transition-[border-color,box-shadow] duration-150 hover:border-border-strong focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-destructive/20';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** Leading adornment (icon). */
  leading?: ReactNode;
  trailing?: ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ className, leading, trailing, ...props }, ref) {
  if (!leading && !trailing) return <input ref={ref} className={cn(base, 'h-9 px-3 pointer-coarse:h-10', className)} {...props} />;
  return (
    <span className="relative flex w-full items-center">
      {leading ? <span className="pointer-events-none absolute start-2.5 flex text-faint [&_svg]:size-4" aria-hidden>{leading}</span> : null}
      <input ref={ref} className={cn(base, 'h-9 px-3 pointer-coarse:h-10', leading && 'ps-8', trailing && 'pe-9', className)} {...props} />
      {trailing ? <span className="absolute end-1.5 flex items-center">{trailing}</span> : null}
    </span>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...props }, ref) {
  return <textarea ref={ref} className={cn(base, 'min-h-[72px] resize-y px-3 py-2 leading-relaxed', className)} {...props} />;
});

export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn('text-xs font-medium text-muted-foreground', className)} {...props} />;
}

/** Label + control + hint/error wiring (aria-describedby, aria-invalid). */
export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: string;
  error?: string | undefined;
  children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode;
  className?: string;
}) {
  const id = useId();
  const descId = hint || error ? `${id}-d` : undefined;
  return (
    <div className={cn('grid gap-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      {children({ id, ...(descId ? { 'aria-describedby': descId } : {}), ...(error ? { 'aria-invalid': true } : {}) })}
      {error ? (
        <p id={descId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={descId} className="text-xs text-faint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

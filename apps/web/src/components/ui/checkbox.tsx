'use client';
import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

/** Native checkbox (best AT support), styled with accent-color. */
export const Checkbox = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>>(function Checkbox({ className, ...props }, ref) {
  return <input ref={ref} type="checkbox" className={cn('size-4 shrink-0 cursor-pointer rounded accent-[var(--primary)] disabled:cursor-not-allowed', className)} {...props} />;
});

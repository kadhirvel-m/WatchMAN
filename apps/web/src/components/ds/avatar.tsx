'use client';
import { Avatar as A } from 'radix-ui';
import { cn } from '@/lib/utils';

const sizes = { xs: 'size-5 text-[9px]', sm: 'size-6 text-[10px]', md: 'size-8 text-xs', lg: 'size-10 text-sm' } as const;
const hues = ['bg-accent text-primary', 'bg-gold-muted text-gold', 'bg-info-bg text-info', 'bg-sev-high-bg text-sev-high', 'bg-success-bg text-success'] as const;

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase() || '?';
}

/** User avatar with deterministic tinted initials fallback. */
export function Avatar({ name, src, size = 'md', className }: { name: string; src?: string | null; size?: keyof typeof sizes; className?: string }) {
  const hue = hues[[...name].reduce((h, c) => h + c.charCodeAt(0), 0) % hues.length];
  return (
    <A.Root className={cn('inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-semibold ring-1 ring-inset ring-foreground/10', sizes[size], hue, className)}>
      {src ? <A.Image src={src} alt="" className="size-full object-cover" /> : null}
      <A.Fallback delayMs={src ? 300 : 0} aria-hidden>
        {initials(name)}
      </A.Fallback>
    </A.Root>
  );
}

export function AvatarStack({ names, max = 3, size = 'sm' }: { names: string[]; max?: number; size?: keyof typeof sizes }) {
  const shown = names.slice(0, max);
  return (
    <span className="flex items-center -space-x-1.5">
      {shown.map((n, i) => (
        <Avatar key={`${n}${i}`} name={n} size={size} className="ring-2 ring-surface" />
      ))}
      {names.length > max ? (
        <span className={cn('tabular inline-flex items-center justify-center rounded-full bg-surface-3 font-medium text-muted-foreground ring-2 ring-surface', sizes[size])}>+{names.length - max}</span>
      ) : null}
    </span>
  );
}

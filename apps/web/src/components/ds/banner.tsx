import type { ReactNode } from 'react';
import { Eye, FlaskConical, Info, Lock, Siren, WifiOff } from 'lucide-react';
import { cn } from '@/lib/utils';

const kinds = {
  demo: { icon: FlaskConical, cls: 'bg-gold-muted text-gold border-gold/20', role: 'note' },
  emergency: { icon: Siren, cls: 'bg-destructive text-destructive-foreground border-transparent', role: 'alert' },
  readonly: { icon: Lock, cls: 'bg-warning-bg text-warning border-warning/20', role: 'status' },
  viewas: { icon: Eye, cls: 'bg-info-bg text-info border-info/20', role: 'status' },
  offline: { icon: WifiOff, cls: 'bg-surface-3 text-foreground border-border-strong', role: 'status' },
  info: { icon: Info, cls: 'bg-accent text-primary border-brand-line', role: 'note' },
} as const;
export type BannerKind = keyof typeof kinds;

/** Full-width system strip under the top bar: demo, emergency, read-only, view-as, offline. */
export function Banner({ kind, children, action, className, ...rest }: { kind: BannerKind; children: ReactNode; action?: ReactNode; className?: string; 'data-testid'?: string }) {
  const k = kinds[kind];
  const Icon = k.icon;
  return (
    <div role={k.role} className={cn('flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-1.5 text-xs font-medium sm:px-6', k.cls, className)} {...rest}>
      <Icon className={cn('size-3.5 shrink-0', kind === 'emergency' && 'animate-blink')} aria-hidden />
      <span className="min-w-0 flex-1">{children}</span>
      {action ? <span className="shrink-0">{action}</span> : null}
    </div>
  );
}

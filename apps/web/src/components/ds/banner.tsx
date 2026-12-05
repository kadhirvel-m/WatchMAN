import type { ReactNode } from 'react';
import { CircleCheck, CircleX, Eye, FlaskConical, Info, Lock, Siren, TriangleAlert, Wrench, WifiOff } from 'lucide-react';
import { cn } from '@/lib/utils';

const kinds = {
  demo: { icon: FlaskConical, cls: 'bg-gold-muted text-gold border-gold/20', role: 'note' },
  emergency: { icon: Siren, cls: 'bg-destructive text-destructive-foreground border-transparent', role: 'alert' },
  readonly: { icon: Lock, cls: 'bg-warning-bg text-warning border-warning/20', role: 'status' },
  viewas: { icon: Eye, cls: 'bg-info-bg text-info border-info/20', role: 'status' },
  offline: { icon: WifiOff, cls: 'bg-surface-3 text-foreground border-border-strong', role: 'status' },
  info: { icon: Info, cls: 'bg-accent text-primary border-brand-line', role: 'note' },
  maintenance: { icon: Wrench, cls: 'bg-info-bg text-info border-info/20', role: 'status' },
  warning: { icon: TriangleAlert, cls: 'bg-warning-bg text-warning border-warning/20', role: 'status' },
  success: { icon: CircleCheck, cls: 'bg-success-bg text-success border-success/20', role: 'status' },
  error: { icon: CircleX, cls: 'bg-destructive-muted text-destructive border-destructive/20', role: 'alert' },
} as const;
export type BannerKind = keyof typeof kinds;

/** Full-width system strip under the top bar: demo, emergency, read-only, view-as, offline, maintenance, billing. */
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

const noticeKinds = {
  success: { icon: CircleCheck, cls: 'border-success/30 bg-success-bg text-success', role: 'status' },
  danger: { icon: CircleX, cls: 'border-destructive/30 bg-destructive-muted text-destructive', role: 'alert' },
  warning: { icon: TriangleAlert, cls: 'border-warning/30 bg-warning-bg text-warning', role: 'status' },
  info: { icon: Info, cls: 'border-info/30 bg-info-bg text-info', role: 'status' },
} as const;
export type NoticeTone = keyof typeof noticeKinds;

/** Inline outcome / advisory box inside a page or card (icon + text, never colour alone). */
export function Notice({ tone, children, action, className, testId }: { tone: NoticeTone; children: ReactNode; action?: ReactNode; className?: string; testId?: string }) {
  const n = noticeKinds[tone];
  const Icon = n.icon;
  return (
    <div role={n.role} className={cn('flex flex-wrap items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-[13px]', n.cls, className)} data-testid={testId} data-tone={tone}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 text-foreground">{children}</div>
      {action}
    </div>
  );
}

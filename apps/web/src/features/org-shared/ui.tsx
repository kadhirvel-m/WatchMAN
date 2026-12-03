'use client';
/**
 * Small building blocks shared by the organisation screens. Candidates for promotion to components/ds or
 * components/wm (see the org builder report): DetailList, IdChip, BackLink, Countdown, SlaBadge, JsonViewer,
 * ApiErrorState (501-aware), ConflictNotice, GatedButton, PageSkeleton, StatusBadge.
 */
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { ArrowLeft, Check, Clock, Copy, Construction, RefreshCw, TriangleAlert } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { Badge, type BadgeProps } from '@/components/ds/badge';
import { Button, IconButton, type ButtonProps } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { Tooltip } from '@/components/ds/tooltip';
import type { WriteGate } from './standing';

/** Key/value grid for detail pages (stacks on phones). */
export function DetailList({ items, className, cols = 1 }: { items: ({ label: string; value: ReactNode; mono?: boolean; full?: boolean } | false | null | undefined)[]; className?: string; cols?: 1 | 2 }) {
  return (
    <dl className={cn('grid gap-x-6 gap-y-3 text-[13px]', cols === 2 && 'sm:grid-cols-2', className)}>
      {items.filter(Boolean).map((it) => {
        const i = it as { label: string; value: ReactNode; mono?: boolean; full?: boolean };
        return (
          <div key={i.label} className={cn('grid min-w-0 gap-0.5 sm:grid-cols-[minmax(7.5rem,auto)_1fr] sm:gap-3', i.full && cols === 2 && 'sm:col-span-2')}>
            <dt className="text-xs text-faint sm:pt-px">{i.label}</dt>
            <dd className={cn('min-w-0 break-words text-foreground', i.mono && 'font-mono text-xs')}>{i.value ?? '—'}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/** Truncated identifier with a copy button. */
export function IdChip({ value, short = 8, label }: { value: string | null | undefined; short?: number; label?: string }) {
  const t = useTranslations('orgShared');
  const [copied, setCopied] = useState(false);
  if (!value) return <span>—</span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <code className="truncate font-mono text-xs text-muted-foreground" title={value}>
        {value.length > short + 2 ? `${value.slice(0, short)}…` : value}
      </code>
      <IconButton
        size="xs"
        label={copied ? t('copied') : (label ?? t('copy'))}
        onClick={() => {
          void navigator.clipboard?.writeText(value).catch(() => undefined);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      </IconButton>
    </span>
  );
}

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="mb-3 inline-flex items-center gap-1.5 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
      <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
      {children}
    </Link>
  );
}

const HOUR = 3_600_000;
/** Time left until a deadline ("in 19 h", "3 d overdue") with urgency colour. */
export function Countdown({ to, warnHours = 48, className, doneLabel }: { to: string | null | undefined; warnHours?: number; className?: string; doneLabel?: string }) {
  const t = useTranslations('orgShared.countdown');
  const f = useFormatter();
  const now = useNow({ updateInterval: 30_000 }).getTime();
  if (!to) return <span className={className}>—</span>;
  const ms = new Date(to).getTime() - now;
  const abs = Math.abs(ms);
  const d = Math.floor(abs / (24 * HOUR));
  const h = Math.floor((abs % (24 * HOUR)) / HOUR);
  const m = Math.max(1, Math.floor((abs % HOUR) / 60_000));
  const span = d > 0 ? t('dh', { d, h }) : h > 0 ? t('hm', { h, m }) : t('m', { m });
  const tone: BadgeProps['tone'] = ms < 0 ? 'danger' : ms < warnHours * HOUR ? 'warning' : 'neutral';
  return (
    <Badge tone={tone} className={className} title={f.dateTime(new Date(to), 'short')}>
      <Clock aria-hidden />
      {ms < 0 ? (doneLabel ?? t('overdue', { span })) : t('left', { span })}
    </Badge>
  );
}

/** Response SLA: overdue / due soon / on track / met. */
export function SlaBadge({ due, done }: { due: string | null | undefined; done?: boolean }) {
  const t = useTranslations('orgShared.sla');
  if (done) return <Badge tone="success" size="sm">{t('met')}</Badge>;
  if (!due) return <Badge tone="neutral" size="sm">{t('none')}</Badge>;
  return <Countdown to={due} warnHours={4} className="h-[18px] px-1.5 text-2xs" doneLabel={t('breached')} />;
}

/** Read-only, syntax-tinted JSON (audit details, data request results). */
export function JsonViewer({ value, label }: { value: unknown; label: string }) {
  const text = JSON.stringify(value ?? null, null, 2);
  const html = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?)/g, (_m, str: string | undefined, colon: string | undefined, lit: string | undefined, num: string | undefined) => {
      if (str) return colon ? `<span class="text-primary">${str}</span>${colon}` : `<span class="text-gold">${str}</span>`;
      if (lit) return `<span class="text-info">${lit}</span>`;
      return `<span class="text-sev-high">${num}</span>`;
    });
  return (
    <pre aria-label={label} tabIndex={0} className="scrollbar-thin max-h-96 overflow-auto rounded-lg border border-border bg-inset p-3 font-mono text-xs leading-relaxed text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring">
      {/* eslint-disable-next-line react/no-danger -- escaped above; only colour spans are added */}
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  );
}

export const isNotImplemented = (e: unknown) => e instanceof ApiError && e.status === 501;

/** ErrorState that explains 501 (contract-first operation not live on the gateway yet). */
export function ApiErrorState({ error, onRetry, compact, className }: { error: unknown; onRetry?: () => void; compact?: boolean; className?: string }) {
  const t = useTranslations('orgShared');
  if (isNotImplemented(error)) {
    return (
      <div role="alert" className={cn('flex flex-col items-center justify-center gap-1.5 px-6 text-center', compact ? 'py-6' : 'py-12', className)}>
        <div aria-hidden className="mb-1 grid size-10 place-items-center rounded-xl border border-gold/25 bg-gold-muted text-gold [&_svg]:size-5">
          <Construction />
        </div>
        <p className="text-[13px] font-medium">{t('notImplemented')}</p>
        <p className="max-w-sm text-xs text-muted-foreground">{t('notImplementedHint')}</p>
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry} className="mt-2">
            <RefreshCw aria-hidden />
            {t('retry')}
          </Button>
        ) : null}
      </div>
    );
  }
  return <ErrorState error={error} onRetry={onRetry} compact={compact} className={className} />;
}

/** 409/412 notice: keeps the user's input and offers to reload the latest version. */
export function ConflictNotice({ onReload, className }: { onReload: () => void; className?: string }) {
  const t = useTranslations('orgShared.conflict');
  return (
    <div role="alert" className={cn('flex flex-wrap items-center gap-3 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning', className)}>
      <TriangleAlert className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="font-semibold">{t('title')}</span> {t('body')}
      </span>
      <Button size="xs" variant="outline" onClick={onReload}>
        <RefreshCw aria-hidden />
        {t('reload')}
      </Button>
    </div>
  );
}

/** Button that is disabled with an explanation when the write gate is closed. */
export function GatedButton({ gate, children, ...props }: ButtonProps & { gate: WriteGate }) {
  if (gate.allowed) return <Button {...props}>{children}</Button>;
  return (
    <Tooltip content={gate.reason}>
      <span tabIndex={0} className="inline-flex rounded-md outline-none focus-visible:outline-2 focus-visible:outline-ring" aria-label={gate.reason ?? undefined}>
        <Button {...props} disabled aria-disabled tabIndex={-1} className={cn(props.className, 'pointer-events-none')}>
          {children}
        </Button>
      </span>
    </Tooltip>
  );
}

export function PageSkeleton({ cards = 3, rows = 6 }: { cards?: number; rows?: number }) {
  return (
    <LoadingRegion className="grid gap-4">
      <Skeleton className="h-7 w-64" />
      <Skeleton className="h-4 w-96 max-w-full" />
      {cards ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: cards }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : null}
      <Card className="grid gap-2 p-4">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </Card>
    </LoadingRegion>
  );
}

export function DetailSkeleton() {
  return (
    <LoadingRegion className="grid gap-4">
      <Skeleton className="h-4 w-28" />
      <Skeleton className="h-8 w-80 max-w-full" />
      <div className="grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-72 lg:col-span-2" />
        <Skeleton className="h-72" />
      </div>
    </LoadingRegion>
  );
}

export type Tone = NonNullable<BadgeProps['tone']>;
/** Status chip: tone from a map, label from a translator (with a humanised fallback). */
export function StatusBadge({ value, tones, label, size = 'sm', icon }: { value: string | null | undefined; tones: Record<string, Tone>; label: (v: string) => string; size?: 'sm' | 'md'; icon?: ReactNode }) {
  const v = value ?? 'unknown';
  return (
    <Badge tone={tones[v] ?? 'neutral'} size={size} data-status={v}>
      {icon}
      {label(v)}
    </Badge>
  );
}

export const humanize = (s: string) => s.replace(/[_.]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** Safe translation lookup for enum-like values; falls back to a humanised key. */
export function useEnumLabel(ns: string) {
  const t = useTranslations(ns as never) as unknown as ((k: string) => string) & { has: (k: string) => boolean };
  return (v: string | null | undefined) => (v ? (t.has(v) ? t(v) : humanize(v)) : '—');
}

/** Section card header used on forms: title + optional description, consistent spacing. */
export function FormSection({ title, description, children, aside }: { title: string; description?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="grid gap-4 border-b border-border-subtle py-5 first:pt-0 last:border-b-0 last:pb-0 lg:grid-cols-[16rem_1fr] lg:gap-8">
      <div className="grid content-start gap-1">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        {aside}
      </div>
      <div className="grid min-w-0 content-start gap-4">{children}</div>
    </section>
  );
}

/** Masks an E.164 phone ("+91 ••••• 43210") unless the caller may see it in full. */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '—';
  if (phone.includes('•') || phone.includes('*')) return phone;
  const tail = phone.slice(-5);
  return `${phone.startsWith('+91') ? '+91 ' : ''}••••• ${tail}`;
}

export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '—';
  const m = /^\+91(\d{5})(\d{5})$/.exec(phone);
  return m ? `+91 ${m[1]} ${m[2]}` : phone;
}

const VALIDATION_KEYS = new Set(['required', 'email', 'phone', 'min', 'max', 'number', 'integer', 'enum', 'invalidFormat', 'reasonMin', 'gstin', 'url', 'https', 'permissions', 'phrase', 'consentConfirm', 'range', 'emailOrPhone', 'contactRequired', 'scopes']);
/** Maps a zod/RHF error message (a `validation.*` key) to translated inline text. */
export function useFieldError() {
  const tv = useTranslations('validation') as unknown as (k: string) => string;
  return (err: { message?: string | undefined } | undefined): string | undefined => {
    if (!err) return undefined;
    const k = err.message ?? 'required';
    return tv(VALIDATION_KEYS.has(k) ? k : 'invalidFormat');
  };
}

/** Indian-rupee amount from paise ("₹12,999.00"). */
export function useMoney() {
  const f = useFormatter();
  return (paise: number | null | undefined, opts: { compact?: boolean } = {}) =>
    paise == null ? '—' : f.number(paise / 100, { style: 'currency', currency: 'INR', maximumFractionDigits: opts.compact ? 0 : 2, minimumFractionDigits: opts.compact ? 0 : 2 });
}

export const isConflict = (e: unknown) => e instanceof ApiError && (e.status === 409 || e.status === 412);
export const isPrecondition = (e: unknown) => e instanceof ApiError && e.status === 412;

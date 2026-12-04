'use client';
import { forwardRef, useId, useMemo, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Check, CircleAlert, CircleCheck, Copy, Eye, EyeOff, Info, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { IconButton } from '@/components/ds/button';
import { Input } from '@/components/ds/input';
import { toast } from '@/components/ds/toast';
import { encodeQr, qrPath } from './qr';
import { checkPassword, normaliseDigits, passwordScore, type PasswordCheck } from './utils';

/** QR code as crisp SVG (quiet zone included, always dark-on-white for scanners). */
export function QrCode({ value, label, size = 184, className }: { value: string; label: string; size?: number; className?: string }) {
  const { d, n } = useMemo(() => {
    const m = encodeQr(value);
    return { d: qrPath(m), n: m.length + 8 };
  }, [value]);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${n} ${n}`} width={size} height={size} shapeRendering="crispEdges" className={cn('rounded-lg bg-white', className)}>
      <rect width={n} height={n} fill="#ffffff" />
      <path d={d} fill="#0d1518" />
    </svg>
  );
}

/** Inline alert inside forms (role=alert for errors, status for neutral/success). */
export function FormAlert({ tone = 'danger', children, action, className, ...rest }: { tone?: 'danger' | 'success' | 'info' | 'warning'; children: ReactNode; action?: ReactNode; className?: string; 'data-testid'?: string }) {
  const cls = {
    danger: 'border-destructive/30 bg-destructive-muted text-destructive',
    success: 'border-success/30 bg-success-bg text-success',
    info: 'border-info/30 bg-info-bg text-info',
    warning: 'border-warning/30 bg-warning-bg text-warning',
  }[tone];
  const Icon = tone === 'success' ? CircleCheck : tone === 'info' ? Info : CircleAlert;
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cn('flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[13px] leading-5', cls, className)} {...rest}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/**
 * One-time code entry: a single real input (so autofill, paste and screen readers just work) drawn as
 * six cells. Accepts Tamil / Devanagari numerals and pasted codes with spaces ("123 456").
 */
export const CodeInput = forwardRef<HTMLInputElement, { value: string; onChange: (v: string) => void; length?: number; invalid?: boolean; id?: string; describedBy?: string; label?: string; autoFocus?: boolean; disabled?: boolean; name?: string }>(
  function CodeInput({ value, onChange, length = 6, invalid, id, describedBy, label, autoFocus, disabled, name }, ref) {
    const [focused, setFocused] = useState(false);
    const cells = Array.from({ length }, (_, i) => value[i] ?? '');
    const active = Math.min(value.length, length - 1);
    return (
      <div className="relative">
        <div aria-hidden className="grid gap-2" style={{ gridTemplateColumns: `repeat(${length}, minmax(0, 1fr))` }}>
          {cells.map((c, i) => (
            <span
              key={i}
              className={cn(
                'tabular grid h-12 place-items-center rounded-lg border bg-inset text-xl font-semibold transition-[border-color,box-shadow] duration-150',
                invalid ? 'border-destructive' : 'border-input',
                focused && i === active && !invalid && 'border-ring ring-2 ring-ring/25',
                i === 2 && length === 6 && 'me-1.5',
              )}
            >
              {c || (focused && i === active ? <span className="h-5 w-px animate-blink bg-foreground" /> : null)}
            </span>
          ))}
        </div>
        <input
          ref={ref}
          id={id}
          name={name}
          aria-label={label}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus={autoFocus}
          disabled={disabled}
          maxLength={length * 3}
          value={value}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => onChange(normaliseDigits(e.target.value).slice(0, length))}
          className="absolute inset-0 size-full cursor-text rounded-lg bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring disabled:cursor-not-allowed"
        />
      </div>
    );
  },
);

/** Password input with show/hide and a Caps Lock warning. */
export const PasswordInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function PasswordInput({ className, onKeyUp, ...props }, ref) {
  const t = useTranslations('signIn.password');
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const capsId = useId();
  return (
    <div className="grid gap-1">
      <Input
        ref={ref}
        type={show ? 'text' : 'password'}
        className={cn('h-10', className)}
        spellCheck={false}
        onKeyUp={(e) => {
          setCaps(e.getModifierState?.('CapsLock') ?? false);
          onKeyUp?.(e);
        }}
        trailing={
          <IconButton label={show ? t('hide') : t('show')} size="xs" tooltip={false} onClick={() => setShow((s) => !s)} aria-pressed={show}>
            {show ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
          </IconButton>
        }
        {...props}
        aria-describedby={[props['aria-describedby'], caps ? capsId : null].filter(Boolean).join(' ') || undefined}
      />
      {caps ? (
        <p id={capsId} className="text-xs text-warning">
          {t('capsLock')}
        </p>
      ) : null}
    </div>
  );
});

const SCORE_TONE = ['bg-destructive', 'bg-destructive', 'bg-warning', 'bg-primary', 'bg-success'];

/** Live password-policy checklist + strength meter. */
export function PasswordStrength({ value, personal = [], className }: { value: string; personal?: string[]; className?: string }) {
  const t = useTranslations('signIn.password');
  const c: PasswordCheck = checkPassword(value, personal);
  const score = passwordScore(c);
  const rules: [keyof PasswordCheck, string][] = [
    ['length', t('ruleLength')],
    ['mixed', t('ruleMixed')],
    ['number', t('ruleNumber')],
    ['symbol', t('ruleSymbol')],
    ['common', t('ruleCommon')],
    ['personal', t('rulePersonal')],
  ];
  const labels = [t('strength0'), t('strength1'), t('strength2'), t('strength3'), t('strength4')];
  return (
    <div className={cn('grid gap-2', className)} data-testid="password-strength">
      <div className="flex items-center gap-2">
        <div aria-hidden className="grid flex-1 grid-cols-4 gap-1">
          {[1, 2, 3, 4].map((i) => (
            <span key={i} className={cn('h-1 rounded-full transition-colors', value && score >= i ? SCORE_TONE[score] : 'bg-surface-3')} />
          ))}
        </div>
        <span className="min-w-16 text-end text-xs text-muted-foreground" aria-live="polite">
          {value ? t('strengthLabel', { label: labels[score]! }) : ''}
        </span>
      </div>
      <ul className="grid gap-1 sm:grid-cols-2">
        {rules.map(([k, label]) => (
          <li key={k} className={cn('flex items-start gap-1.5 text-xs', c[k] ? 'text-success' : 'text-faint')}>
            {c[k] ? <Check className="mt-px size-3.5 shrink-0" aria-hidden /> : <X className="mt-px size-3.5 shrink-0" aria-hidden />}
            <span>
              <span className="sr-only">{c[k] ? t('met') : t('notMet')}: </span>
              {label}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Copy-to-clipboard icon button with toast feedback. */
export function CopyButton({ value, label, className }: { value: string; label: string; className?: string }) {
  const t = useTranslations('signIn');
  const [done, setDone] = useState(false);
  return (
    <IconButton
      label={label}
      size="sm"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          toast.success(t('copied'));
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error(t('copyFailed'));
        }
      }}
    >
      {done ? <Check aria-hidden /> : <Copy aria-hidden />}
    </IconButton>
  );
}

/** Small key/value row used on cards. */
export function KeyValue({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid gap-0.5', className)}>
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="min-w-0 break-words text-[13px] text-foreground">{children}</dd>
    </div>
  );
}

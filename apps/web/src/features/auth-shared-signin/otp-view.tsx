'use client';
import { startTransition, useActionState, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowLeft, MessageCircle, MessageSquareText, PencilLine, RotateCw } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { Field, Input } from '@/components/ds/input';
import { phoneStartSchema, otpSchema, normaliseIndianPhone } from '@/lib/validation/auth';
import { sendPhoneOtp, verifyPhoneOtp, type AuthResult } from '@/app/(auth)/login/actions';
import { CodeInput, FormAlert } from '@/features/auth-shared-kit/widgets';
import { nowMs, useCountdown } from '@/features/auth-shared-kit/utils';
import { ResultMessage } from './login-view';
import { cn } from '@/lib/utils';

export const RESEND_MS = 30_000;
export const MAX_TRIES = 3;
type Channel = 'whatsapp' | 'sms';

function fd(values: Record<string, string>): FormData {
  const f = new FormData();
  Object.entries(values).forEach(([k, v]) => f.set(k, v));
  return f;
}

/** Phone OTP sign-in: channel choice, resend cooldown, three tries per code, Tamil numerals accepted. */
export function OtpView({ next }: { next: string }) {
  const t = useTranslations('signIn.otp');
  const ta = useTranslations('auth');
  const tv = useTranslations('validation');
  const router = useRouter();
  const [phone, setPhone] = useState('');
  const [channel, setChannel] = useState<Channel>('whatsapp');
  const [phoneError, setPhoneError] = useState<string>();
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [sends, setSends] = useState(0);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string>();
  const [tries, setTries] = useState(0);
  const left = useCountdown(sentAt ? sentAt + RESEND_MS : null);
  const codeRef = useRef<HTMLInputElement>(null);

  const [sendResult, sendAction, sending] = useActionState(async (prev: AuthResult | null, form: FormData) => {
    const r = await sendPhoneOtp(prev, form);
    if (r?.ok) {
      setStep('code');
      setSentAt(nowMs());
      setTries(0);
      setCode('');
      setCodeError(undefined);
      setTimeout(() => codeRef.current?.focus(), 50);
    }
    return r;
  }, null);
  const [verifyResult, verifyAction, verifying] = useActionState(async (prev: AuthResult | null, form: FormData) => {
    const r = await verifyPhoneOtp(prev, form);
    if (r && !r.ok) {
      if (r.error === 'locked') router.push(`/locked?reason=otp&retry=${r.retryAfterS ?? 900}`);
      if (r.error === 'invalid') {
        setTries((n) => n + 1);
        setCode('');
        codeRef.current?.focus();
      }
    }
    return r;
  }, null);

  const send = (ch: Channel) => {
    setChannel(ch);
    setSends((n) => n + 1);
    startTransition(() => sendAction(fd({ phone, channel: ch, next })));
  };

  const exhausted = tries >= MAX_TRIES;
  const normalised = normaliseIndianPhone(phone);

  if (step === 'phone') {
    return (
      <form
        noValidate
        className="grid gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!phoneStartSchema.safeParse({ phone }).success) return setPhoneError(tv('phone'));
          setPhoneError(undefined);
          send(channel);
        }}
      >
        <Field label={ta('phone')} error={phoneError} hint={t('phoneHint')}>
          {(p) => (
            <Input
              {...p}
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              autoFocus
              className="h-11 ps-12 text-base"
              leading={<span className="text-[13px] font-medium text-muted-foreground">+91</span>}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="98765 43210"
            />
          )}
        </Field>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-xs font-medium text-muted-foreground">{t('channel')}</legend>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['whatsapp', MessageCircle, t('whatsapp'), t('whatsappHint')],
                ['sms', MessageSquareText, t('sms'), t('smsHint')],
              ] as const
            ).map(([v, Icon, label, hint]) => (
              <label
                key={v}
                className={cn(
                  'flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
                  channel === v ? 'border-primary bg-accent' : 'border-border bg-surface hover:border-border-strong',
                )}
              >
                <input type="radio" name="channel" value={v} checked={channel === v} onChange={() => setChannel(v)} className="sr-only" />
                <Icon className={cn('mt-0.5 size-4 shrink-0', channel === v ? 'text-primary' : 'text-faint')} aria-hidden />
                <span className="grid gap-0.5">
                  <span className="text-[13px] font-medium">{label}</span>
                  <span className="text-xs text-muted-foreground">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <ResultMessage result={sendResult} />
        <Button type="submit" size="lg" className="h-11" loading={sending}>
          {t('sendCode')}
        </Button>
        <Link href={`/login${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} className="inline-flex items-center justify-center gap-1.5 rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">
          <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
          {t('usePassword')}
        </Link>
        <p className="text-center text-xs text-faint">{t('notRegistered')}</p>
      </form>
    );
  }

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (exhausted) return;
        if (!otpSchema.safeParse(code).success) return setCodeError(tv('otp'));
        setCodeError(undefined);
        startTransition(() => verifyAction(fd({ phone, token: code, next })));
      }}
    >
      <FormAlert tone="info" data-testid="otp-sent">
        {t('sentTo', { phone: normalised ? `${normalised.slice(0, 3)} ${normalised.slice(3, 8)} ${normalised.slice(8)}` : phone, channel: channel === 'whatsapp' ? t('whatsapp') : t('sms') })}
      </FormAlert>
      <Field label={ta('otp')} error={codeError} hint={t('codeHint')}>
        {(p) => <CodeInput ref={codeRef} id={p.id} describedBy={p['aria-describedby']} invalid={Boolean(codeError) || (verifyResult?.ok === false && verifyResult.error === 'invalid')} value={code} onChange={setCode} disabled={exhausted} />}
      </Field>
      {exhausted ? (
        <FormAlert tone="warning">{t('exhausted')}</FormAlert>
      ) : verifyResult && !verifyResult.ok && verifyResult.error === 'invalid' ? (
        <FormAlert>{t('wrongCode', { left: MAX_TRIES - tries })}</FormAlert>
      ) : (
        <ResultMessage result={verifyResult && !verifyResult.ok && verifyResult.error !== 'invalid' ? verifyResult : null} />
      )}
      {sends > 1 ? <p className="text-xs text-faint">{t('oldCodeInvalid')}</p> : null}
      <Button type="submit" size="lg" className="h-11" loading={verifying} disabled={exhausted}>
        {ta('verify')}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <Button type="button" variant="ghost" size="sm" onClick={() => setStep('phone')}>
          <PencilLine aria-hidden />
          {t('changeNumber')}
        </Button>
        <div className="flex flex-wrap items-center gap-1" aria-live="polite">
          {left > 0 ? (
            <span className="tabular px-2 text-faint" data-testid="resend-countdown">
              {t('resendIn', { seconds: left })}
            </span>
          ) : (
            <>
              <Button type="button" variant="ghost" size="sm" onClick={() => send(channel)} loading={sending}>
                <RotateCw aria-hidden />
                {t('resend')}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => send(channel === 'whatsapp' ? 'sms' : 'whatsapp')}>
                {channel === 'whatsapp' ? t('trySms') : t('tryWhatsapp')}
              </Button>
            </>
          )}
        </div>
      </div>
    </form>
  );
}

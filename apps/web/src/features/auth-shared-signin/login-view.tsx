'use client';
import { startTransition, useActionState, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, Building2, HardHat, KeyRound, Mail, MailCheck, ShieldUser, Smartphone, Store, Truck, UserRound } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { Field, Input } from '@/components/ds/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { magicLinkSchema, passwordLoginSchema, phoneStartSchema, otpSchema } from '@/lib/validation/auth';
import { loginWithPassword, sendMagicLink, sendPhoneOtp, verifyPhoneOtp, type AuthResult } from '@/app/(auth)/login/actions';
import { CodeInput, FormAlert, PasswordInput } from '@/features/auth-shared-kit/widgets';
import { clock, nowMs, useCountdown } from '@/features/auth-shared-kit/utils';

type Reason = 'expired' | 'revoked' | 'reset' | 'signedOut' | 'link' | 'session' | null;

function toFormData(values: Record<string, string>, next: string): FormData {
  const fd = new FormData();
  Object.entries(values).forEach(([k, v]) => fd.set(k, v));
  fd.set('next', next);
  return fd;
}

/** Maps a failed sign-in to the shared message; a lockout goes to /locked with the Retry-After. */
function useResultHandler(result: AuthResult | null, reason: 'login' | 'otp') {
  const router = useRouter();
  useEffect(() => {
    if (result && !result.ok && result.error === 'locked') router.push(`/locked?reason=${reason}&retry=${result.retryAfterS ?? 900}`);
  }, [result, reason, router]);
}

export function ResultMessage({ result }: { result: AuthResult | null }) {
  const t = useTranslations('auth.errors');
  if (!result || result.ok) return null;
  return <FormAlert>{result.error === 'locked' ? t('locked', { minutes: Math.max(1, Math.ceil((result.retryAfterS ?? 60) / 60)) }) : t(result.error)}</FormAlert>;
}

export interface DemoPersona {
  email: string;
  key: 'owner' | 'manager' | 'viewer' | 'logistics' | 'admin' | 'dealer' | 'tech';
}

const PERSONA_ICON = { owner: Store, manager: UserRound, viewer: UserRound, logistics: Truck, admin: ShieldUser, dealer: Building2, tech: HardHat } as const;

export const DEMO_PERSONAS: DemoPersona[] = [
  { key: 'owner', email: 'owner@lakshmijewellers.in' },
  { key: 'manager', email: 'manager@lakshmijewellers.in' },
  { key: 'viewer', email: 'viewer@lakshmijewellers.in' },
  { key: 'logistics', email: 'owner@kaveri-logistics.in' },
  { key: 'admin', email: 'admin@watchman.in' },
  { key: 'dealer', email: 'dealer@securetech.in' },
  { key: 'tech', email: 'tech@watchman.in' },
];

function PasswordForm({ next, demo }: { next: string; demo: boolean }) {
  const t = useTranslations('auth');
  const ts = useTranslations('signIn.login');
  const tv = useTranslations('validation');
  const [result, action, pending] = useActionState(loginWithPassword, null);
  useResultHandler(result, 'login');
  const form = useForm({ resolver: zodResolver(passwordLoginSchema), defaultValues: { email: '', password: '' } });
  const e = form.formState.errors;
  const submit = form.handleSubmit((v) => startTransition(() => action(toFormData(v, next))));
  return (
    <div className="grid gap-5">
      <form noValidate className="grid gap-4" onSubmit={submit} data-testid="password-form">
        <Field label={t('email')} error={e.email ? tv('email') : undefined}>
          {(p) => <Input {...p} type="email" autoComplete="username" inputMode="email" className="h-10" placeholder="name@business.in" {...form.register('email')} />}
        </Field>
        <div className="grid gap-1.5">
          <Field label={t('password')} error={e.password ? tv('passwordMin') : undefined}>
            {(p) => <PasswordInput {...p} autoComplete="current-password" {...form.register('password')} />}
          </Field>
          <Link href="/forgot-password" className="justify-self-end rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            {ts('forgot')}
          </Link>
        </div>
        <ResultMessage result={result} />
        <Button type="submit" loading={pending} size="lg" className="h-11">
          {t('signIn')}
          <ArrowRight aria-hidden className="rtl:rotate-180" />
        </Button>
      </form>
      {demo ? (
        <section aria-labelledby="demo-accounts" className="grid gap-2 rounded-xl border border-gold/25 bg-gold-muted/40 p-3">
          <h2 id="demo-accounts" className="text-xs font-semibold text-gold">
            {ts('demoTitle')}
          </h2>
          <p className="text-xs text-muted-foreground">{ts('demoHint')}</p>
          <div className="grid grid-cols-2 gap-1.5">
            {DEMO_PERSONAS.map((p) => {
              const Icon = PERSONA_ICON[p.key];
              return (
                <button
                  key={p.key}
                  type="button"
                  data-testid={`demo-${p.key}`}
                  disabled={pending}
                  onClick={() => {
                    form.setValue('email', p.email);
                    form.setValue('password', 'WatchMAN@demo1');
                    void submit();
                  }}
                  className="flex min-h-10 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-start text-xs outline-none transition-colors hover:border-border-strong hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                >
                  <Icon className="size-3.5 shrink-0 text-primary" aria-hidden />
                  <span className="grid min-w-0">
                    <span className="font-medium leading-tight">{ts(`persona.${p.key}`)}</span>
                    <span className="truncate text-2xs text-faint">{ts(`personaOrg.${p.key}`)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function MagicForm() {
  const t = useTranslations('auth');
  const ts = useTranslations('signIn.login');
  const tv = useTranslations('validation');
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [result, action, pending] = useActionState(async (prev: AuthResult | null, form: FormData) => {
    const r = await sendMagicLink(prev, form);
    if (r?.ok) setSentAt(nowMs());
    return r;
  }, null);
  const left = useCountdown(sentAt ? sentAt + 60_000 : null);
  const form = useForm({ resolver: zodResolver(magicLinkSchema), defaultValues: { email: '' } });
  const send = form.handleSubmit((v) => startTransition(() => action(toFormData(v, '/'))));
  if (result?.ok) {
    return (
      <div className="grid gap-4">
        <FormAlert tone="success">{t('magicSent')}</FormAlert>
        <div className="flex items-center gap-3 rounded-lg border border-border bg-surface p-3 text-xs text-muted-foreground">
          <MailCheck className="size-5 shrink-0 text-primary" aria-hidden />
          <span>{ts('magicCheck', { email: form.getValues('email') })}</span>
        </div>
        <Button variant="secondary" disabled={left > 0 || pending} onClick={() => void send()}>
          {left > 0 ? ts('resendIn', { time: clock(left) }) : ts('resendLink')}
        </Button>
      </div>
    );
  }
  return (
    <form noValidate className="grid gap-4" onSubmit={send}>
      <Field label={t('email')} error={form.formState.errors.email ? tv('email') : undefined} hint={t('magicHint')}>
        {(p) => <Input {...p} type="email" autoComplete="email" inputMode="email" className="h-10" placeholder="name@business.in" {...form.register('email')} />}
      </Field>
      <ResultMessage result={result} />
      <Button type="submit" loading={pending} size="lg" className="h-11">
        {t('sendMagic')}
      </Button>
    </form>
  );
}

function PhoneForm({ next }: { next: string }) {
  const t = useTranslations('auth');
  const ts = useTranslations('signIn.login');
  const tv = useTranslations('validation');
  const [phone, setPhone] = useState('');
  const [sendResult, sendAction, sending] = useActionState(sendPhoneOtp, null);
  const [verifyResult, verifyAction, verifying] = useActionState(verifyPhoneOtp, null);
  useResultHandler(verifyResult, 'otp');
  const [phoneError, setPhoneError] = useState<string>();
  const [otp, setOtp] = useState('');
  const [otpError, setOtpError] = useState<string>();
  const sent = sendResult?.ok === true;

  return (
    <div className="grid gap-4">
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(ev) => {
          ev.preventDefault();
          const p = phoneStartSchema.safeParse({ phone });
          if (!p.success) return setPhoneError(tv('phone'));
          setPhoneError(undefined);
          startTransition(() => sendAction(toFormData({ phone, channel: 'sms' }, next)));
        }}
      >
        <Field label={t('phone')} error={phoneError} hint={t('phoneHint')}>
          {(p) => (
            <Input
              {...p}
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              className="h-10 ps-12"
              leading={<span className="text-[13px] font-medium text-muted-foreground">+91</span>}
              value={phone}
              onChange={(ev) => setPhone(ev.target.value)}
              placeholder="98765 43210"
              readOnly={sent}
            />
          )}
        </Field>
        <ResultMessage result={sendResult} />
        {!sent ? (
          <Button type="submit" loading={sending} size="lg" className="h-11">
            {t('sendOtp')}
          </Button>
        ) : null}
      </form>
      {sent ? (
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (!otpSchema.safeParse(otp).success) return setOtpError(tv('otp'));
            setOtpError(undefined);
            startTransition(() => verifyAction(toFormData({ phone, token: otp }, next)));
          }}
        >
          <FormAlert tone="info">{t('otpSent')}</FormAlert>
          <Field label={t('otp')} error={otpError}>
            {(p) => <CodeInput id={p.id} describedBy={p['aria-describedby']} invalid={Boolean(otpError)} value={otp} onChange={setOtp} />}
          </Field>
          <ResultMessage result={verifyResult} />
          <Button type="submit" loading={verifying} size="lg" className="h-11">
            {t('verify')}
          </Button>
        </form>
      ) : null}
      <Link href={`/login/otp${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} className="justify-self-center rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">
        {ts('otpFullPage')}
      </Link>
    </div>
  );
}

export function LoginView({ next, reason, demo }: { next: string; reason: Reason; demo: boolean }) {
  const t = useTranslations('auth');
  const ts = useTranslations('signIn.login');
  return (
    <div className="grid gap-5">
      {reason === 'link' || reason === 'session' ? <FormAlert>{t('errors.link')}</FormAlert> : null}
      {reason === 'expired' || reason === 'revoked' || reason === 'reset' || reason === 'signedOut' ? (
        <FormAlert tone={reason === 'reset' ? 'success' : 'info'}>{ts(`reason.${reason}`)}</FormAlert>
      ) : null}
      <Tabs defaultValue="password" className="min-w-0">
        <TabsList aria-label={t('method')} className="min-w-0 flex-wrap gap-1 rounded-lg border border-border bg-inset p-1">
          {(
            [
              ['password', KeyRound, t('tabPassword')],
              ['magic', Mail, t('tabMagic')],
              ['phone', Smartphone, t('tabPhone')],
            ] as const
          ).map(([v, Icon, label]) => (
            <TabsTrigger
              key={v}
              value={v}
              className="mb-0 h-8 flex-1 justify-center rounded-md border-b-0 px-2 data-[state=active]:bg-surface-3 data-[state=active]:shadow-card pointer-coarse:h-9"
            >
              <Icon aria-hidden />
              <span className="truncate">{label}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="password" className="pt-5">
          <PasswordForm next={next} demo={demo} />
        </TabsContent>
        <TabsContent value="magic" className="pt-5">
          <MagicForm />
        </TabsContent>
        <TabsContent value="phone" className="pt-5">
          <PhoneForm next={next} />
        </TabsContent>
      </Tabs>
      <p className="text-center text-xs text-faint">{ts('noAccount')}</p>
    </div>
  );
}

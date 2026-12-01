'use client';
import { useActionState, useState, startTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { KeyRound, Mail, Smartphone } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { magicLinkSchema, passwordLoginSchema, phoneStartSchema, otpSchema } from '@/lib/validation/auth';
import { loginWithPassword, sendMagicLink, sendPhoneOtp, verifyPhoneOtp, type AuthResult } from './actions';

function ResultMessage({ result }: { result: AuthResult | null }) {
  const t = useTranslations('auth.errors');
  if (!result || result.ok) return null;
  return (
    <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {result.error === 'locked' ? t('locked', { minutes: Math.max(1, Math.ceil((result.retryAfterS ?? 60) / 60)) }) : t(result.error)}
    </p>
  );
}

function toFormData(values: Record<string, string>, next: string): FormData {
  const fd = new FormData();
  Object.entries(values).forEach(([k, v]) => fd.set(k, v));
  fd.set('next', next);
  return fd;
}

function PasswordForm({ next }: { next: string }) {
  const t = useTranslations('auth');
  const tv = useTranslations('validation');
  const [result, action, pending] = useActionState(loginWithPassword, null);
  const form = useForm({ resolver: zodResolver(passwordLoginSchema), defaultValues: { email: '', password: '' } });
  const e = form.formState.errors;
  return (
    <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => startTransition(() => action(toFormData(v, next))))}>
      <Field label={t('email')} required error={e.email ? tv('email') : undefined}>
        <Input type="email" autoComplete="username" inputMode="email" {...form.register('email')} />
      </Field>
      <Field label={t('password')} required error={e.password ? tv('passwordMin') : undefined}>
        <Input type="password" autoComplete="current-password" {...form.register('password')} />
      </Field>
      <ResultMessage result={result} />
      <Button type="submit" loading={pending} size="lg">
        {t('signIn')}
      </Button>
    </form>
  );
}

function MagicForm() {
  const t = useTranslations('auth');
  const tv = useTranslations('validation');
  const [result, action, pending] = useActionState(sendMagicLink, null);
  const form = useForm({ resolver: zodResolver(magicLinkSchema), defaultValues: { email: '' } });
  if (result?.ok) {
    return (
      <p role="status" className="rounded-md bg-success-bg px-3 py-3 text-sm text-success">
        {t('magicSent')}
      </p>
    );
  }
  return (
    <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => startTransition(() => action(toFormData(v, '/'))))}>
      <Field label={t('email')} required error={form.formState.errors.email ? tv('email') : undefined} description={t('magicHint')}>
        <Input type="email" autoComplete="email" inputMode="email" {...form.register('email')} />
      </Field>
      <ResultMessage result={result} />
      <Button type="submit" loading={pending} size="lg">
        {t('sendMagic')}
      </Button>
    </form>
  );
}

function PhoneForm({ next }: { next: string }) {
  const t = useTranslations('auth');
  const tv = useTranslations('validation');
  const [phone, setPhone] = useState('');
  const [sendResult, sendAction, sending] = useActionState(sendPhoneOtp, null);
  const [verifyResult, verifyAction, verifying] = useActionState(verifyPhoneOtp, null);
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
          startTransition(() => sendAction(toFormData({ phone }, next)));
        }}
      >
        <Field label={t('phone')} required error={phoneError} description={t('phoneHint')}>
          <Input type="tel" autoComplete="tel" inputMode="tel" value={phone} onChange={(ev) => setPhone(ev.target.value)} placeholder="+91 98765 43210" readOnly={sent} />
        </Field>
        <ResultMessage result={sendResult} />
        {!sent ? (
          <Button type="submit" loading={sending} size="lg">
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
          <p role="status" className="text-sm text-muted-foreground">
            {t('otpSent')}
          </p>
          <Field label={t('otp')} required error={otpError}>
            <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(ev) => setOtp(ev.target.value.replace(/\D/g, ''))} className="tabular tracking-[0.4em]" />
          </Field>
          <ResultMessage result={verifyResult} />
          <Button type="submit" loading={verifying} size="lg">
            {t('verify')}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

export function LoginForm({ next, linkError }: { next: string; linkError: boolean }) {
  const t = useTranslations('auth');
  return (
    <div className="grid gap-5">
      {linkError ? (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {t('errors.link')}
        </p>
      ) : null}
      <Tabs defaultValue="password">
        <TabsList className="grid w-full grid-cols-3" aria-label={t('method')}>
          <TabsTrigger value="password" className="gap-1.5">
            <KeyRound className="size-4" aria-hidden />
            <span className="truncate">{t('tabPassword')}</span>
          </TabsTrigger>
          <TabsTrigger value="magic" className="gap-1.5">
            <Mail className="size-4" aria-hidden />
            <span className="truncate">{t('tabMagic')}</span>
          </TabsTrigger>
          <TabsTrigger value="phone" className="gap-1.5">
            <Smartphone className="size-4" aria-hidden />
            <span className="truncate">{t('tabPhone')}</span>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="password">
          <PasswordForm next={next} />
        </TabsContent>
        <TabsContent value="magic">
          <MagicForm />
        </TabsContent>
        <TabsContent value="phone">
          <PhoneForm next={next} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

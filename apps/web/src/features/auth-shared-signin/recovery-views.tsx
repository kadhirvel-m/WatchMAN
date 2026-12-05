'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, LogOut, MailCheck, Smartphone } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { Field, Input } from '@/components/ds/input';
import { emailSchema } from '@/lib/validation/auth';
import { requestPasswordReset } from '@/app/(auth)/forgot-password/actions';
import { setNewPassword, type ResetResult } from '@/app/(auth)/reset-password/actions';
import { FormAlert, PasswordInput, PasswordStrength } from '@/features/auth-shared-kit/widgets';
import { checkPassword, clock, nowMs, passwordAcceptable, useCountdown } from '@/features/auth-shared-kit/utils';

export function ForgotPasswordView() {
  const t = useTranslations('signIn.forgot');
  const ta = useTranslations('auth');
  const tv = useTranslations('validation');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [error, setError] = useState<'rateLimited' | 'server' | null>(null);
  const left = useCountdown(sentAt ? sentAt + 60_000 : null);
  const form = useForm({ resolver: zodResolver(z.object({ email: emailSchema })), defaultValues: { email: '' } });

  const send = form.handleSubmit(async ({ email }) => {
    setError(null);
    const r = await requestPasswordReset(email);
    if (r.ok) {
      setSentTo(email);
      setSentAt(nowMs());
    } else if (r.error !== 'validation') setError(r.error);
  });

  return (
    <div className="grid gap-5">
      {sentTo ? (
        <div className="grid gap-4" data-testid="reset-sent">
          <FormAlert tone="success">{t('sent', { email: sentTo })}</FormAlert>
          <ul className="grid gap-2 rounded-xl border border-border bg-surface p-3.5 text-xs text-muted-foreground">
            <li className="flex gap-2">
              <MailCheck className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
              {t('tipSpam')}
            </li>
            <li className="flex gap-2">
              <MailCheck className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
              {t('tipExpiry')}
            </li>
          </ul>
          {error ? <FormAlert>{ta(`errors.${error}`)}</FormAlert> : null}
          <Button variant="secondary" disabled={left > 0 || form.formState.isSubmitting} onClick={() => void send()}>
            {left > 0 ? t('resendIn', { time: clock(left) }) : t('resend')}
          </Button>
        </div>
      ) : (
        <form noValidate className="grid gap-4" onSubmit={send}>
          <Field label={ta('email')} error={form.formState.errors.email ? tv('email') : undefined} hint={t('hint')}>
            {(p) => <Input {...p} type="email" autoComplete="email" inputMode="email" autoFocus className="h-10" {...form.register('email')} />}
          </Field>
          {error ? <FormAlert>{ta(`errors.${error}`)}</FormAlert> : null}
          <Button type="submit" size="lg" className="h-11" loading={form.formState.isSubmitting}>
            {t('submit')}
          </Button>
        </form>
      )}
      <div className="flex items-start gap-2.5 rounded-xl border border-border bg-surface p-3.5 text-xs text-muted-foreground">
        <Smartphone className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        <p>
          {t('phoneOnly')}{' '}
          <Link href="/login/otp" className="font-medium text-primary hover:underline">
            {t('phoneOnlyLink')}
          </Link>
        </p>
      </div>
      <Link href="/login" className="inline-flex items-center justify-center gap-1.5 rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">
        <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
        {t('back')}
      </Link>
    </div>
  );
}

export function ResetPasswordView({ email, hasSession }: { email: string | null; hasSession: boolean }) {
  const t = useTranslations('signIn.reset');
  const router = useRouter();
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ResetResult | null>(null);
  const personal = email ? [email.split('@')[0]!, 'watchman', 'lakshmi', 'kaveri'] : ['watchman'];
  const ok = passwordAcceptable(checkPassword(pw, personal));
  const mismatch = confirm.length > 0 && confirm !== pw;

  if (result?.ok) {
    return (
      <div className="grid gap-4" data-testid="reset-done">
        <FormAlert tone="success">{t('done')}</FormAlert>
        <div className="flex items-start gap-2.5 rounded-xl border border-border bg-surface p-3.5 text-xs text-muted-foreground">
          <LogOut className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          <p>{result.signedOutOthers ? t('othersSignedOut') : t('othersManual')}</p>
        </div>
        <Button size="lg" className="h-11" onClick={() => router.push(hasSession ? '/' : '/login?reason=reset')}>
          {hasSession ? t('continue') : t('signInNow')}
        </Button>
      </div>
    );
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setTouched(true);
        if (!ok || mismatch || !confirm) return;
        setBusy(true);
        const r = await setNewPassword({ password: pw });
        setBusy(false);
        setResult(r);
      }}
    >
      {email ? <p className="text-xs text-muted-foreground">{t('forAccount', { email })}</p> : null}
      <Field label={t('newPassword')} error={touched && !ok ? t('policyError') : undefined}>
        {(p) => <PasswordInput {...p} autoComplete="new-password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />}
      </Field>
      <PasswordStrength value={pw} personal={personal} />
      <Field label={t('confirm')} error={(touched || confirm.length >= pw.length) && mismatch ? t('mismatch') : touched && !confirm ? t('confirmRequired') : undefined}>
        {(p) => <PasswordInput {...p} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
      </Field>
      <FormAlert tone="info">{t('signOutNote')}</FormAlert>
      {result && !result.ok ? (
        <FormAlert action={result.error === 'expired' ? <Link href="/forgot-password" className="text-xs font-medium underline">{t('newLink')}</Link> : undefined}>
          {t(`errors.${result.error}`)}
        </FormAlert>
      ) : null}
      <Button type="submit" size="lg" className="h-11" loading={busy}>
        {t('submit')}
      </Button>
    </form>
  );
}

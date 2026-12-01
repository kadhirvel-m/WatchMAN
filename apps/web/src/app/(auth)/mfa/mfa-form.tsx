'use client';
import { useActionState, useState, startTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { otpSchema } from '@/lib/validation/auth';
import { signOut } from '@/app/actions';
import { enrollTotp, verifyTotp } from './actions';

export function MfaForm({ factorId: initialFactor, next }: { factorId: string | null; next: string }) {
  const t = useTranslations('mfa');
  const tv = useTranslations('validation');
  const [factorId, setFactorId] = useState(initialFactor);
  const [enroll, setEnroll] = useState<{ qr: string; secret: string } | null>(null);
  const [enrollError, setEnrollError] = useState(false);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string>();
  const [result, action, pending] = useActionState(verifyTotp, null);
  const [enrolling, setEnrolling] = useState(false);

  if (!factorId) {
    return (
      <div className="grid gap-4">
        <ol className="list-decimal space-y-1 ps-5 text-sm text-muted-foreground">
          <li>{t('step1')}</li>
          <li>{t('step2')}</li>
          <li>{t('step3')}</li>
        </ol>
        {enrollError ? <p role="alert" className="text-sm text-destructive">{t('enrollFailed')}</p> : null}
        <Button
          size="lg"
          loading={enrolling}
          onClick={async () => {
            setEnrolling(true);
            const r = await enrollTotp();
            setEnrolling(false);
            if (r.ok) {
              setFactorId(r.factorId);
              setEnroll({ qr: r.qr, secret: r.secret });
            } else setEnrollError(true);
          }}
        >
          {t('setUp')}
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      {enroll ? (
        <div className="grid justify-items-center gap-2 rounded-lg border bg-surface p-4">
          {enroll.qr ? (
            // eslint-disable-next-line @next/next/no-img-element -- data: URL from Supabase enrolment
            <img src={enroll.qr} alt={t('qrAlt')} width={180} height={180} className="rounded bg-white p-2" />
          ) : null}
          <p className="text-xs text-muted-foreground">{t('manualKey')}</p>
          <code className="tabular break-all rounded bg-surface-2 px-2 py-1 text-sm">{enroll.secret}</code>
        </div>
      ) : null}
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!otpSchema.safeParse(code).success) return setCodeError(tv('otp'));
          setCodeError(undefined);
          const fd = new FormData();
          fd.set('factorId', factorId);
          fd.set('code', code);
          fd.set('next', next);
          startTransition(() => action(fd));
        }}
      >
        <Field label={t('code')} required error={codeError} description={t('codeHint')}>
          <Input
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            className="tabular text-center text-lg tracking-[0.5em]"
            autoFocus
          />
        </Field>
        {result && !result.ok ? (
          <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {t(`errors.${result.error}`)}
          </p>
        ) : null}
        <Button type="submit" size="lg" loading={pending}>
          {t('verify')}
        </Button>
      </form>
      <form action={signOut}>
        <Button type="submit" variant="link" className="w-full">
          {t('useAnother')}
        </Button>
      </form>
    </div>
  );
}

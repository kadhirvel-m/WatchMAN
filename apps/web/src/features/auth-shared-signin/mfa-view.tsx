'use client';
import { startTransition, useActionState, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ChevronDown, Clock3, LifeBuoy, Mail, MessageCircle, Phone, UserRoundCog } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { Field } from '@/components/ds/input';
import { otpSchema } from '@/lib/validation/auth';
import { signOut } from '@/app/actions';
import { verifyTotp, type MfaResult } from '@/app/(auth)/mfa/actions';
import { CodeInput, FormAlert } from '@/features/auth-shared-kit/widgets';
import { SUPPORT } from '@/features/auth-shared-kit/support';

/** TOTP challenge (P07): six-digit code, clock-skew help, lost-device path, lockout → /locked. */
export function MfaView({ factorId, next }: { factorId: string; next: string }) {
  const t = useTranslations('mfa');
  const ts = useTranslations('signIn.mfa');
  const tv = useTranslations('validation');
  const router = useRouter();
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string>();
  const [wrong, setWrong] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const [result, action, pending] = useActionState(async (prev: MfaResult, form: FormData) => {
    const r = await verifyTotp(prev, form);
    if (r && r.ok === false) {
      if (r.error === 'locked') router.push('/locked?reason=mfa&retry=600');
      if (r.error === 'session') router.push('/session-expired?reason=expired&next=' + encodeURIComponent(next));
      if (r.error === 'invalid') {
        setWrong((n) => n + 1);
        setCode('');
        ref.current?.focus();
      }
    }
    return r;
  }, null);

  return (
    <div className="grid gap-5">
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!otpSchema.safeParse(code).success) return setCodeError(tv('otp'));
          setCodeError(undefined);
          const f = new FormData();
          f.set('factorId', factorId);
          f.set('code', code);
          f.set('next', next);
          startTransition(() => action(f));
        }}
      >
        <Field label={t('code')} error={codeError} hint={t('codeHint')}>
          {(p) => <CodeInput ref={ref} id={p.id} describedBy={p['aria-describedby']} value={code} onChange={setCode} invalid={Boolean(codeError) || result?.ok === false} autoFocus />}
        </Field>
        {result && result.ok === false && result.error !== 'session' ? <FormAlert>{t(`errors.${result.error}`)}</FormAlert> : null}
        {wrong >= 1 ? (
          <FormAlert tone="info">
            <span className="flex items-start gap-1.5">
              <Clock3 className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {ts('clockSkew')}
            </span>
          </FormAlert>
        ) : null}
        <Button type="submit" size="lg" className="h-11" loading={pending}>
          {t('verify')}
        </Button>
      </form>

      <details className="group rounded-xl border border-border bg-surface open:shadow-card">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3.5 py-3 text-[13px] font-medium outline-none focus-visible:outline-2 focus-visible:outline-ring">
          <span className="flex items-center gap-2">
            <LifeBuoy className="size-4 text-primary" aria-hidden />
            {ts('lostDevice')}
          </span>
          <ChevronDown className="size-4 text-faint transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="grid gap-3 border-t border-border px-3.5 py-3 text-xs text-muted-foreground">
          <p>{ts('lostIntro')}</p>
          <ol className="grid gap-2">
            <li className="flex gap-2">
              <UserRoundCog className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
              <span>{ts('lostOwner')}</span>
            </li>
            <li className="flex gap-2">
              <LifeBuoy className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
              <span>{ts('lostStaff')}</span>
            </li>
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="secondary" size="sm">
              <a href={SUPPORT.whatsapp} target="_blank" rel="noreferrer">
                <MessageCircle aria-hidden />
                {ts('whatsappSupport')}
              </a>
            </Button>
            <Button asChild variant="secondary" size="sm">
              <a href={SUPPORT.phoneHref}>
                <Phone aria-hidden />
                {SUPPORT.phone}
              </a>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <a href={`mailto:${SUPPORT.email}?subject=${encodeURIComponent(ts('emailSubject'))}`}>
                <Mail aria-hidden />
                {SUPPORT.email}
              </a>
            </Button>
          </div>
        </div>
      </details>

      <form action={signOut}>
        <Button type="submit" variant="link" className="w-full text-xs">
          {t('useAnother')}
        </Button>
      </form>
    </div>
  );
}

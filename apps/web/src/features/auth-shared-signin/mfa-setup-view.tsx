'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowRight, CircleCheck, Download, KeyRound, Printer, ScanLine, ShieldAlert, Smartphone } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { Checkbox } from '@/components/ds/controls';
import { Field } from '@/components/ds/input';
import { Stepper } from '@/components/ds/progress';
import { otpSchema } from '@/lib/validation/auth';
import { enrollTotp } from '@/app/(auth)/mfa/actions';
import { confirmEnrollment } from '@/app/(auth)/mfa/setup/actions';
import { CodeInput, CopyButton, FormAlert, QrCode } from '@/features/auth-shared-kit/widgets';
import { groupSecret } from '@/features/auth-shared-kit/utils';

export function otpauthUri(secret: string, account: string): string {
  return `otpauth://totp/${encodeURIComponent('WatchMAN')}:${encodeURIComponent(account)}?secret=${secret}&issuer=WatchMAN&algorithm=SHA1&digits=6&period=30`;
}

const APPS = ['Google Authenticator', 'Microsoft Authenticator', '1Password', 'Authy'];

/** Authenticator enrolment: app → QR / manual key → first code → recovery codes shown once. */
export function MfaSetupView({ account, next, required, enrolled }: { account: string; next: string; required: boolean; enrolled: boolean }) {
  const t = useTranslations('signIn.mfaSetup');
  const tm = useTranslations('mfa');
  const tv = useTranslations('validation');
  const router = useRouter();
  const [replacing, setReplacing] = useState(!enrolled);
  const [step, setStep] = useState(0);
  const [enrol, setEnrol] = useState<{ factorId: string; secret: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string>();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);

  const steps = [
    { id: 'app', label: t('stepApp') },
    { id: 'scan', label: t('stepScan') },
    { id: 'code', label: t('stepCode') },
    { id: 'save', label: t('stepSave') },
  ];

  if (!replacing) {
    return (
      <div className="grid gap-4" data-testid="mfa-already">
        <FormAlert tone="success">{t('already')}</FormAlert>
        <Button size="lg" className="h-11" onClick={() => router.push(next)}>
          {t('continue')}
          <ArrowRight aria-hidden className="rtl:rotate-180" />
        </Button>
        <Button variant="secondary" onClick={() => setReplacing(true)}>
          {t('replace')}
        </Button>
      </div>
    );
  }

  const start = async () => {
    setBusy(true);
    setError(null);
    const r = await enrollTotp();
    setBusy(false);
    if (r.ok) {
      setEnrol({ factorId: r.factorId, secret: r.secret });
      setStep(1);
    } else setError(r.error === 'session' ? tm('errors.session') : tm('enrollFailed'));
  };

  const confirm = async () => {
    if (!enrol) return;
    if (!otpSchema.safeParse(code).success) return setCodeError(tv('otp'));
    setCodeError(undefined);
    setBusy(true);
    setError(null);
    const r = await confirmEnrollment({ factorId: enrol.factorId, code });
    setBusy(false);
    if (r.ok) {
      setCodes(r.recoveryCodes);
      setStep(3);
    } else {
      if (r.error === 'locked') router.push('/locked?reason=mfa&retry=600');
      setError(tm(`errors.${r.error}`));
      setCode('');
      codeRef.current?.focus();
    }
  };

  const download = () => {
    if (!codes) return;
    const blob = new Blob([`WatchMAN recovery codes for ${account}\n${new Date().toISOString()}\n\n${codes.join('\n')}\n\n${t('codesFileNote')}\n`], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'watchman-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="grid gap-5">
      {required && step < 3 ? <FormAlert tone="warning">{t('required')}</FormAlert> : null}
      <Stepper steps={steps} current={step} label={t('progress')} />

      {step === 0 ? (
        <div className="grid gap-4">
          <p className="text-[13px] text-muted-foreground">{t('appIntro')}</p>
          <ul className="grid grid-cols-2 gap-2">
            {APPS.map((a) => (
              <li key={a} className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs font-medium">
                <Smartphone className="size-3.5 text-primary" aria-hidden />
                {a}
              </li>
            ))}
          </ul>
          {error ? <FormAlert>{error}</FormAlert> : null}
          <Button size="lg" className="h-11" loading={busy} onClick={() => void start()}>
            {tm('setUp')}
          </Button>
        </div>
      ) : null}

      {step === 1 && enrol ? (
        <div className="grid gap-4">
          <div className="grid justify-items-center gap-3 rounded-xl border border-border bg-surface p-4">
            <QrCode value={otpauthUri(enrol.secret, account)} label={tm('qrAlt')} />
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ScanLine className="size-3.5" aria-hidden />
              {t('scanHint')}
            </p>
          </div>
          <div className="grid gap-1.5">
            <p className="text-xs font-medium text-muted-foreground">{tm('manualKey')}</p>
            <div className="flex items-center gap-2 rounded-lg border border-border bg-inset px-3 py-2">
              <code className="tabular min-w-0 flex-1 break-all font-mono text-sm tracking-wider" data-testid="mfa-secret">
                {groupSecret(enrol.secret)}
              </code>
              <CopyButton value={enrol.secret} label={t('copyKey')} />
            </div>
            <p className="text-xs text-faint">{t('manualHint')}</p>
          </div>
          <Button
            size="lg"
            className="h-11"
            onClick={() => {
              setStep(2);
              setTimeout(() => codeRef.current?.focus(), 50);
            }}
          >
            {t('scanned')}
          </Button>
        </div>
      ) : null}

      {step === 2 ? (
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void confirm();
          }}
        >
          <Field label={tm('code')} error={codeError} hint={tm('codeHint')}>
            {(p) => <CodeInput ref={codeRef} id={p.id} describedBy={p['aria-describedby']} value={code} onChange={setCode} invalid={Boolean(codeError || error)} />}
          </Field>
          {error ? <FormAlert>{error}</FormAlert> : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant="secondary" onClick={() => setStep(1)}>
              {t('backToQr')}
            </Button>
            <Button type="submit" size="lg" className="h-11 flex-1" loading={busy}>
              {t('activate')}
            </Button>
          </div>
        </form>
      ) : null}

      {step === 3 ? (
        <div className="grid gap-4" data-testid="mfa-done">
          <FormAlert tone="success">
            <span className="flex items-center gap-1.5">
              <CircleCheck className="size-4" aria-hidden />
              {t('activated')}
            </span>
          </FormAlert>
          {codes ? (
            <>
              <div className="grid gap-2 rounded-xl border border-gold/30 bg-gold-muted/40 p-4">
                <p className="flex items-center gap-1.5 text-[13px] font-semibold text-gold">
                  <KeyRound className="size-4" aria-hidden />
                  {t('codesTitle')}
                </p>
                <p className="text-xs text-muted-foreground">{t('codesHint')}</p>
                <ol className="tabular grid grid-cols-2 gap-x-4 gap-y-1.5 py-2 font-mono text-sm" data-testid="recovery-codes">
                  {codes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ol>
                <div className="flex flex-wrap gap-2 print:hidden">
                  <Button variant="secondary" size="sm" onClick={download}>
                    <Download aria-hidden />
                    {t('download')}
                  </Button>
                  <CopyButton value={codes.join('\n')} label={t('copyCodes')} />
                  <Button variant="ghost" size="sm" onClick={() => window.print()}>
                    <Printer aria-hidden />
                    {t('print')}
                  </Button>
                </div>
              </div>
              <label className="flex items-start gap-2.5 text-[13px]">
                <Checkbox checked={saved} onCheckedChange={(v) => setSaved(v === true)} className="mt-0.5" aria-describedby="codes-once" />
                <span>
                  {t('savedConfirm')}
                  <span id="codes-once" className="block text-xs text-faint">
                    {t('shownOnce')}
                  </span>
                </span>
              </label>
            </>
          ) : (
            <FormAlert tone="info">
              <span className="flex items-start gap-1.5">
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                {t('noCodes')}
              </span>
            </FormAlert>
          )}
          <Button
            size="lg"
            className="h-11"
            disabled={Boolean(codes) && !saved}
            onClick={() => {
              router.push(next);
              router.refresh();
            }}
          >
            {t('continue')}
            <ArrowRight aria-hidden className="rtl:rotate-180" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

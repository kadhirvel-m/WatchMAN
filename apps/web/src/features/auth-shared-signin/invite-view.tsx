'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { ArrowRight, Building2, CalendarClock, Gem, Languages, Lock, Truck, UserRoundCheck } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { Badge } from '@/components/ds/badge';
import { Field } from '@/components/ds/input';
import { setLocale } from '@/i18n/actions';
import { acceptInvite, switchAccountForInvite } from '@/app/(auth)/invite/[token]/actions';
import { setNewPassword } from '@/app/(auth)/reset-password/actions';
import { FormAlert, PasswordInput, PasswordStrength } from '@/features/auth-shared-kit/widgets';
import { checkPassword, passwordAcceptable } from '@/features/auth-shared-kit/utils';
import { cn } from '@/lib/utils';
import type { InvitePreview } from './invite-preview';

export function useRoleLabel() {
  const t = useTranslations('shell.roles');
  return (role: string) => (t.has(role as never) ? t(role as never) : role.replace(/_/g, ' '));
}

export function InviteView({ token, tokenHash, preview, signedInAs }: { token: string; tokenHash?: string; preview: InvitePreview | null; signedInAs: { name: string; email: string | null } | null }) {
  const t = useTranslations('signIn.invite');
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const locale = useLocale() as 'en' | 'ta';
  const roleLabel = useRoleLabel();
  const router = useRouter();
  const [lang, setLang] = useState<'en' | 'ta'>(locale);
  const [switching, startSwitch] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'expired' | 'revoked' | 'server' | 'validation' | null>(null);
  const [accepted, setAccepted] = useState<{ next: string; mfa: boolean } | null>(null);
  const [pw, setPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState(false);

  const go = (a: { next: string; mfa: boolean }) => {
    router.push(a.mfa ? `/mfa/setup?next=${encodeURIComponent(a.next)}` : a.next);
    router.refresh();
  };

  if (preview && preview.state !== 'valid') {
    return (
      <div className="grid gap-4" data-testid={preview.state === 'accepted' ? 'invite-already-accepted' : `invite-${preview.state}`}>
        <FormAlert tone={preview.state === 'accepted' ? 'info' : 'warning'}>
          {preview.state === 'accepted' ? t('accepted') : preview.state === 'expired' ? (preview.invitedBy ? t('expired', { inviter: preview.invitedBy }) : t('expiredAnon')) : t('revoked')}
        </FormAlert>
        {preview.state !== 'accepted' ? <p className="text-xs text-muted-foreground">{t('askAgain', { tenant: preview.tenantName })}</p> : null}
        <Button variant="secondary" onClick={() => router.push('/login')}>
          {t('toSignIn')}
        </Button>
      </div>
    );
  }

  if (accepted) {
    const ok = passwordAcceptable(checkPassword(pw));
    return (
      <div className="grid gap-4" data-testid="invite-accepted">
        <FormAlert tone="success">{t('joined', { tenant: preview?.tenantName ?? 'WatchMAN' })}</FormAlert>
        <div className="grid gap-1">
          <p className="text-[13px] font-medium">{t('passwordTitle')}</p>
          <p className="text-xs text-muted-foreground">{t('passwordHint')}</p>
        </div>
        <Field label={t('password')} error={pwError ? t('passwordError') : undefined}>
          {(p) => <PasswordInput {...p} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />}
        </Field>
        <PasswordStrength value={pw} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="ghost" onClick={() => go(accepted)}>
            {t('skip')}
          </Button>
          <Button
            className="flex-1"
            size="lg"
            loading={pwBusy}
            onClick={async () => {
              if (!ok) return setPwError(true);
              setPwBusy(true);
              const r = await setNewPassword({ password: pw });
              setPwBusy(false);
              if (r.ok) go(accepted);
              else setPwError(true);
            }}
          >
            {t('savePassword')}
            <ArrowRight aria-hidden className="rtl:rotate-180" />
          </Button>
        </div>
      </div>
    );
  }

  const VerticalIcon = preview?.vertical === 'logistics' ? Truck : Gem;
  return (
    <div className="grid gap-5">
      {signedInAs ? (
        <FormAlert
          tone="warning"
          data-testid="invite-other-account"
          action={
            <Button size="xs" variant="secondary" loading={switching} onClick={() => startSwitch(() => switchAccountForInvite(token))}>
              {t('switchAccount')}
            </Button>
          }
        >
          {t('otherAccount', { name: signedInAs.email ?? signedInAs.name })}
        </FormAlert>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-border bg-surface shadow-card">
        <div className="flex items-center gap-3 border-b border-border bg-gradient-to-br from-accent to-transparent p-4">
          <span aria-hidden className="grid size-11 place-items-center rounded-xl border border-brand-line bg-surface text-primary">
            {preview ? <VerticalIcon className="size-5" /> : <Building2 className="size-5" />}
          </span>
          <div className="min-w-0">
            <p className="truncate text-base font-semibold">{preview?.tenantName ?? t('genericTenant')}</p>
            <p className="text-xs text-muted-foreground">{preview ? (preview.invitedBy ? t('invitedBy', { name: preview.invitedBy }) : t('invitedByTeam')) : t('genericBody')}</p>
          </div>
        </div>
        {preview ? (
          <p className="border-b border-border-subtle px-4 py-2 text-2xs text-faint" data-testid="invite-masked">
            {t('maskedNote')}
          </p>
        ) : null}
        {preview ? (
          <dl className="grid grid-cols-2 gap-3 p-4 text-[13px]">
            <div className="grid gap-0.5">
              <dt className="flex items-center gap-1 text-xs text-faint">
                <UserRoundCheck className="size-3.5" aria-hidden />
                {t('role')}
              </dt>
              <dd className="font-medium">{roleLabel(preview.roleKey)}</dd>
            </div>
            <div className="grid gap-0.5">
              <dt className="text-xs text-faint">{t('scope')}</dt>
              <dd className="font-medium">{preview.scopeName ?? t('allSites')}</dd>
            </div>
            <div className="col-span-2 grid gap-0.5">
              <dt className="flex items-center gap-1 text-xs text-faint">
                <CalendarClock className="size-3.5" aria-hidden />
                {t('expires')}
              </dt>
              <dd>
                <time dateTime={preview.expiresAt}>{f.relativeTime(new Date(preview.expiresAt), now)}</time>
              </dd>
            </div>
          </dl>
        ) : null}
        {preview?.billingHold ? (
          <div className="flex items-start gap-2 border-t border-border bg-warning-bg px-4 py-2.5 text-xs text-warning" data-testid="invite-suspended">
            <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{t('suspended')}</span>
          </div>
        ) : null}
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Languages className="size-3.5" aria-hidden />
          {t('language')}
        </legend>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              ['en', 'English', t('englishHint')],
              ['ta', 'தமிழ்', t('tamilHint')],
            ] as const
          ).map(([v, label, hint]) => (
            <label
              key={v}
              className={cn(
                'grid cursor-pointer gap-0.5 rounded-xl border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
                lang === v ? 'border-primary bg-accent' : 'border-border bg-surface hover:border-border-strong',
              )}
            >
              <input
                type="radio"
                name="lang"
                value={v}
                checked={lang === v}
                className="sr-only"
                onChange={async () => {
                  setLang(v);
                  await setLocale(v);
                  router.refresh();
                }}
              />
              <span lang={v} className="text-[15px] font-semibold">
                {label}
              </span>
              <span className="text-xs text-muted-foreground">{hint}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {error ? <FormAlert>{t(`errors.${error}`)}</FormAlert> : null}
      <Button
        size="lg"
        className="h-11"
        loading={busy}
        data-testid="accept-invite"
        onClick={async () => {
          setBusy(true);
          setError(null);
          const r = await acceptInvite({ token, locale: lang, ...(tokenHash ? { tokenHash } : {}) });
          setBusy(false);
          if (r.ok) setAccepted({ next: r.next, mfa: r.mfa });
          else setError(r.error);
        }}
      >
        {t('accept')}
        <ArrowRight aria-hidden className="rtl:rotate-180" />
      </Button>
      <p className="text-center text-xs text-faint">{t('terms')}</p>
      {preview ? (
        <Badge tone="outline" size="sm" className="justify-self-center">
          {t('secureLink')}
        </Badge>
      ) : null}
    </div>
  );
}

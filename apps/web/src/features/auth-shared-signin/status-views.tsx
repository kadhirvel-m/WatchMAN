'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowRight, FileClock, KeyRound, Mail, MessageCircle, Phone, RotateCw, Trash2, UserRoundCog } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { FormAlert } from '@/features/auth-shared-kit/widgets';
import { SUPPORT } from '@/features/auth-shared-kit/support';
import { clock, useCountdown } from '@/features/auth-shared-kit/utils';

/** Prefix every form uses for drafts kept across a sign-out (sessionStorage, this tab only). */
export const DRAFT_PREFIX = 'wm:draft:';

export function listDrafts(): { key: string; path: string; savedAt: string | null }[] {
  try {
    const out: { key: string; path: string; savedAt: string | null }[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(DRAFT_PREFIX)) continue;
      let savedAt: string | null = null;
      try {
        savedAt = (JSON.parse(sessionStorage.getItem(key) ?? '{}') as { savedAt?: string }).savedAt ?? null;
      } catch {
        /* plain string draft */
      }
      out.push({ key, path: key.slice(DRAFT_PREFIX.length).split('#')[0] || '/', savedAt });
    }
    return out;
  } catch {
    return [];
  }
}

export function SessionExpiredView({ next, reason, stillSignedIn }: { next: string; reason: 'idle' | 'revoked' | 'expired'; stillSignedIn: boolean }) {
  const t = useTranslations('signIn.expired');
  const [drafts, setDrafts] = useState<ReturnType<typeof listDrafts>>([]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage is client-only; read it after mount to avoid a hydration mismatch
    setDrafts(listDrafts());
  }, []);
  const loginHref = `/login?reason=${reason === 'revoked' ? 'revoked' : 'expired'}${next !== '/' ? `&next=${encodeURIComponent(next)}` : ''}`;
  return (
    <div className="grid gap-4">
      {reason === 'revoked' ? <FormAlert tone="warning">{t('revokedNote')}</FormAlert> : null}
      {drafts.length ? (
        <div className="grid gap-2 rounded-xl border border-border bg-surface p-3.5" data-testid="drafts-kept">
          <p className="flex items-center gap-2 text-[13px] font-medium">
            <FileClock className="size-4 text-primary" aria-hidden />
            {t('drafts', { count: drafts.length })}
          </p>
          <p className="text-xs text-muted-foreground">{t('draftsHint')}</p>
          <ul className="grid gap-1 text-xs">
            {drafts.slice(0, 4).map((d) => (
              <li key={d.key} className="tabular truncate font-mono text-faint">
                {d.path}
              </li>
            ))}
          </ul>
          <Button
            variant="ghost"
            size="sm"
            className="justify-self-start"
            onClick={() => {
              drafts.forEach((d) => sessionStorage.removeItem(d.key));
              setDrafts([]);
            }}
          >
            <Trash2 aria-hidden />
            {t('discard')}
          </Button>
        </div>
      ) : null}
      {stillSignedIn ? (
        <Button asChild size="lg" className="h-11">
          <Link href={next}>
            {t('continue')}
            <ArrowRight aria-hidden className="rtl:rotate-180" />
          </Link>
        </Button>
      ) : (
        <Button asChild size="lg" className="h-11">
          <Link href={loginHref} data-testid="sign-in-again">
            {t('signInAgain')}
            <ArrowRight aria-hidden className="rtl:rotate-180" />
          </Link>
        </Button>
      )}
      <p className="text-center text-xs text-faint">{reason === 'idle' ? t('idleFooter') : t('securityFooter')}</p>
    </div>
  );
}

export function LockedView({ retryS, reason }: { retryS: number; reason: 'login' | 'mfa' | 'otp' }) {
  const t = useTranslations('signIn.locked');
  const [until] = useState(() => Date.now() + retryS * 1000);
  const left = useCountdown(until);
  const pct = retryS > 0 ? Math.round(((retryS - left) / retryS) * 100) : 100;
  const r = 34;
  const c = 2 * Math.PI * r;
  return (
    <div className="grid gap-5">
      <div className="flex items-center gap-4 rounded-xl border border-border bg-surface p-4">
        <svg viewBox="0 0 80 80" className="size-20 shrink-0 -rotate-90" aria-hidden>
          <circle cx="40" cy="40" r={r} fill="none" strokeWidth="6" className="stroke-surface-3" />
          <circle cx="40" cy="40" r={r} fill="none" strokeWidth="6" strokeLinecap="round" className="stroke-primary transition-[stroke-dashoffset] duration-1000 ease-linear" strokeDasharray={c} strokeDashoffset={c - (c * pct) / 100} />
        </svg>
        <div className="grid gap-0.5" aria-live="polite">
          <p className="text-xs text-faint">{left > 0 ? t('tryAgainIn') : t('readyNow')}</p>
          <p className="tabular text-2xl font-semibold tracking-tight" data-testid="lock-countdown">
            {left > 0 ? clock(left) : '0:00'}
          </p>
        </div>
      </div>
      <Button asChild size="lg" className="h-11" disabled={left > 0}>
        {left > 0 ? (
          <span aria-disabled="true" data-testid="retry-disabled">
            <RotateCw aria-hidden />
            {t('retry')}
          </span>
        ) : (
          <Link href={reason === 'otp' ? '/login/otp' : '/login'}>
            <RotateCw aria-hidden />
            {t('retry')}
          </Link>
        )}
      </Button>
      <ul className="grid gap-2.5 text-xs text-muted-foreground">
        <li className="flex gap-2">
          <KeyRound className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
          <span>
            {t('forgotTip')}{' '}
            <Link href="/forgot-password" className="font-medium text-primary hover:underline">
              {t('forgotLink')}
            </Link>
          </span>
        </li>
        <li className="flex gap-2">
          <UserRoundCog className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
          <span>{t('ownerTip')}</span>
        </li>
      </ul>
      <div className="grid gap-2 rounded-xl border border-border bg-surface p-3.5">
        <p className="text-[13px] font-medium">{t('supportTitle')}</p>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="secondary" size="sm">
            <a href={SUPPORT.whatsapp} target="_blank" rel="noreferrer">
              <MessageCircle aria-hidden />
              WhatsApp
            </a>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <a href={SUPPORT.phoneHref}>
              <Phone aria-hidden />
              {SUPPORT.phone}
            </a>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <a href={`mailto:${SUPPORT.email}`}>
              <Mail aria-hidden />
              {SUPPORT.email}
            </a>
          </Button>
        </div>
        <p className="text-2xs text-faint">{t('supportHours')}</p>
      </div>
    </div>
  );
}

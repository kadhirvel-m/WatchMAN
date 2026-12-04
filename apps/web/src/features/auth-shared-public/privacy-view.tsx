'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { CircleCheck, FileQuestion, Languages, MessageCircle, Send, ShieldOff } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { Checkbox, RadioGroup } from '@/components/ds/controls';
import { Field, Input, Textarea } from '@/components/ds/input';
import { useOnline } from '@/features/auth-shared-kit/hooks';
import { RadioCard } from '@/features/auth-shared-kit/radio-card';
import { SUPPORT } from '@/features/auth-shared-kit/support';
import { CopyButton, FormAlert, KeyValue } from '@/features/auth-shared-kit/widgets';
import { toE164 } from '@/features/auth-shared-welcome/model';
import { PublicError, submitPrivacyRequest, type PrivacyKind, type PrivacyReceipt, type Signage } from './public-api';

const KINDS: PrivacyKind[] = ['access', 'erasure', 'correction', 'withdraw_consent', 'grievance'];

/**
 * /privacy-request/[code] — DPDP request from the QR on the CCTV signage. Tamil first (the page wraps this
 * in a provider for `lang`); the toggle switches to English. Signage details come from a fixture in mock mode.
 */
export function PrivacyView({ code, lang, signage, unknown = false }: { code: string; lang: 'ta' | 'en'; signage: Signage | null; unknown?: boolean }) {
  const t = useTranslations('privacyIntake');
  const f = useFormatter();
  const online = useOnline();
  const [kind, setKind] = useState<PrivacyKind>('access');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [visited, setVisited] = useState('');
  const [details, setDetails] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; retry?: number | null } | null>(null);
  const [receipt, setReceipt] = useState<PrivacyReceipt | null>(null);
  const wa = signage?.whatsapp.replace(/\D/g, '') ?? SUPPORT.whatsapp.replace(/\D/g, '');
  const waHref = `https://wa.me/${wa}?text=${encodeURIComponent(t('waText', { code }))}`;

  const errs = {
    name: tried && name.trim().length < 2 ? t('err.name') : undefined,
    phone: tried && !toE164(phone) ? t('err.phone') : undefined,
    details: tried && details.trim().length < 10 ? t('err.details') : undefined,
    confirm: tried && !confirm ? t('err.confirm') : undefined,
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (name.trim().length < 2 || !toE164(phone) || details.trim().length < 10 || !confirm) return;
    setBusy(true);
    setError(null);
    try {
      const text = details.trim();
      setReceipt(
        await submitPrivacyRequest({
          code,
          // The contract has no "withdraw consent" type: it is an erasure request, labelled in the details.
          request_type: kind === 'withdraw_consent' ? 'erasure' : kind,
          subject_type: 'visitor',
          name: name.trim().slice(0, 120),
          phone: toE164(phone)!,
          ...(visited ? { occurred_at: new Date(Math.min(Date.parse(`${visited}T12:00:00+05:30`), Date.now())).toISOString() } : {}),
          details: (kind === 'withdraw_consent' ? `[Withdraw consent] ${text}` : text).slice(0, 2000),
        }),
      );
    } catch (err) {
      setError(err instanceof PublicError ? { code: err.status === 429 ? 'rate' : err.code === 'revoked' ? 'revoked' : err.status === 404 ? 'unknown' : err.status === 501 ? 'unavailable' : 'generic', retry: err.retryAfter } : { code: 'generic' });
    } finally {
      setBusy(false);
    }
  };

  const toggle = (
    <Link href={`?lang=${lang === 'ta' ? 'en' : 'ta'}`} className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring" lang={lang === 'ta' ? 'en' : 'ta'} data-testid="privacy-lang">
      <Languages className="size-3.5" aria-hidden />
      {t('switch')}
    </Link>
  );
  const WhatsApp = (
    <a href={waHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-lg border border-success/30 bg-success-bg px-3 py-2 text-[13px] font-medium text-success hover:brightness-95 focus-visible:outline-2 focus-visible:outline-ring" data-testid="privacy-whatsapp">
      <MessageCircle className="size-4" aria-hidden />
      {t('whatsapp')}
    </a>
  );

  if (signage?.revoked || unknown || error?.code === 'unknown' || error?.code === 'revoked') {
    const revoked = signage?.revoked || error?.code === 'revoked';
    return (
      <div className="mx-auto grid max-w-md justify-items-center gap-3 py-8 text-center" lang={lang} data-testid={revoked ? 'privacy-revoked' : 'privacy-unknown'}>
        <div className="justify-self-end">{toggle}</div>
        <span className="grid size-14 place-items-center rounded-2xl bg-surface-2 text-faint">{revoked ? <ShieldOff className="size-7" aria-hidden /> : <FileQuestion className="size-7" aria-hidden />}</span>
        <h1 className="text-lg font-semibold">{revoked ? t('revoked.title') : t('unknown.title')}</h1>
        <p className="text-[13px] leading-5 text-muted-foreground">{revoked ? t('revoked.body', { org: signage?.organisation ?? '' }) : t('unknown.body', { code })}</p>
        {WhatsApp}
      </div>
    );
  }

  if (receipt) {
    return (
      <div className="mx-auto grid max-w-lg gap-4" lang={lang} data-testid="privacy-receipt">
        <div className="grid justify-items-center gap-2 text-center">
          <CircleCheck className="size-10 text-success" aria-hidden />
          <h1 className="text-lg font-semibold">{t('done.title')}</h1>
          <p className="text-[13px] leading-5 text-muted-foreground">{t('done.body', { org: signage?.organisation ?? t('theBusiness') })}</p>
        </div>
        <dl className="grid gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2">
          <KeyValue label={t('done.reference')}>
            <span className="inline-flex items-center gap-1 font-mono text-[15px] font-semibold" data-testid="privacy-reference">
              {receipt.reference}
              <CopyButton value={receipt.reference} label={t('done.copy')} />
            </span>
          </KeyValue>
          <KeyValue label={t('done.due')}>{f.dateTime(new Date(receipt.due_at), { day: 'numeric', month: 'long', year: 'numeric' })}</KeyValue>
        </dl>
        <p className="text-xs leading-5 text-muted-foreground">{t('done.next')}</p>
        <div className="flex justify-center">{WhatsApp}</div>
      </div>
    );
  }

  return (
    <div className="mx-auto grid max-w-2xl gap-5" lang={lang} data-testid="privacy">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <p className="text-2xs font-semibold uppercase tracking-wide text-primary">{t('eyebrow')}</p>
          <h1 className="text-xl font-semibold tracking-tight">{t('title')}</h1>
          <p className="text-[13px] leading-5 text-muted-foreground">{signage ? t('subtitle', { org: signage.organisation, site: signage.site[lang] }) : t('subtitleGeneric', { code })}</p>
        </div>
        {toggle}
      </div>
      {!online ? <FormAlert tone="warning">{t('offline')}</FormAlert> : null}
      <form onSubmit={submit} noValidate className="grid gap-5 rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-6">
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-[13px] font-medium">{t('kindLabel')}</legend>
          <RadioGroup value={kind} onValueChange={(v) => setKind(v as PrivacyKind)} aria-label={t('kindLabel')} className="grid gap-2 sm:grid-cols-2">
            {KINDS.map((k) => (
              <RadioCard key={k} value={k} title={t(`kind.${k}`)} hint={t(`kindHint.${k}`)} />
            ))}
          </RadioGroup>
        </fieldset>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field label={t('name')} error={errs.name}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />}
          </Field>
          <Field label={t('phone')} hint={t('phoneHint')} error={errs.phone}>
            {(p) => <Input {...p} value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel-national" leading={<span className="text-xs text-faint">+91</span>} />}
          </Field>
          <Field label={t('visited')} hint={t('visitedHint')}>
            {(p) => <Input {...p} type="date" value={visited} onChange={(e) => setVisited(e.target.value)} />}
          </Field>
        </div>
        <Field label={t('details')} hint={t('detailsHint')} error={errs.details}>
          {(p) => <Textarea {...p} value={details} onChange={(e) => setDetails(e.target.value)} rows={4} maxLength={2000} />}
        </Field>
        <div className="grid gap-1">
          <label className="flex items-start gap-2 text-[13px] leading-5">
            <Checkbox checked={confirm} onCheckedChange={(v) => setConfirm(v === true)} className="mt-0.5" aria-invalid={Boolean(errs.confirm)} />
            {t('confirm')}
          </label>
          {errs.confirm ? (
            <p role="alert" className="text-xs text-destructive">
              {errs.confirm}
            </p>
          ) : null}
        </div>
        {error ? (
          <FormAlert data-testid="privacy-error">{error.code === 'rate' ? t('err.rate', { min: Math.max(1, Math.ceil((error.retry ?? 600) / 60)) }) : error.code === 'revoked' ? t('revoked.title') : error.code === 'unknown' ? t('unknown.title') : error.code === 'unavailable' ? t('err.unavailable') : t('err.generic')}</FormAlert>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-2xs leading-4 text-faint">{t('privacyNote')}</p>
          <Button type="submit" loading={busy} disabled={!online} data-testid="privacy-submit">
            <Send aria-hidden />
            {t('submit')}
          </Button>
        </div>
      </form>
      <div className="grid gap-2 rounded-xl border border-border bg-surface p-4 text-[13px] sm:grid-cols-[1fr_auto] sm:items-center">
        <div>
          <p className="font-medium">{t('altTitle')}</p>
          <p className="text-xs text-muted-foreground">{signage ? t('altBody', { officer: signage.grievance_officer }) : t('altBodyGeneric')}</p>
        </div>
        {WhatsApp}
      </div>
    </div>
  );
}

'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { CircleCheck, Clock3, FileQuestion, Languages, Mail, MessageCircle, Send, ShieldOff, Target, UserRound } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { Checkbox, RadioGroup } from '@/components/ds/controls';
import { Select } from '@/components/ds/select';
import { Field, Input, Textarea } from '@/components/ds/input';
import { useOnline } from '@/features/auth-shared-kit/hooks';
import { RadioCard } from '@/features/auth-shared-kit/radio-card';
import { SUPPORT } from '@/features/auth-shared-kit/support';
import { CopyButton, FormAlert, KeyValue } from '@/features/auth-shared-kit/widgets';
import { toE164 } from '@/features/auth-shared-welcome/model';
import { PublicError, submitPrivacyRequest, type PrivacyKind, type PrivacyReceipt, type PrivacySubject, type Signage } from './public-api';

const KINDS: PrivacyKind[] = ['access', 'erasure', 'correction', 'withdraw_consent', 'grievance'];
const SUBJECTS: PrivacySubject[] = ['visitor', 'customer', 'staff', 'vendor', 'other'];

/**
 * /privacy-request/[code] — DPDP request from the QR on the CCTV signage. Tamil first (the page wraps this
 * in a provider for `lang`); the toggle switches to English. The notice comes from GET /public/signage/{code}.
 */
export function PrivacyView({ code, lang, signage, unknown = false }: { code: string; lang: 'ta' | 'en'; signage: Signage | null; unknown?: boolean }) {
  const t = useTranslations('privacyIntake');
  const f = useFormatter();
  const online = useOnline();
  const [kind, setKind] = useState<PrivacyKind>('access');
  const [subject, setSubject] = useState<PrivacySubject>('visitor');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [visited, setVisited] = useState('');
  const [details, setDetails] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; retry?: number | null } | null>(null);
  const [receipt, setReceipt] = useState<PrivacyReceipt | null>(null);
  const wa = (signage?.phone ?? SUPPORT.whatsapp).replace(/\D/g, '');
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
          request_type: kind,
          subject_type: subject,
          name: name.trim().slice(0, 120),
          phone: toE164(phone)!,
          ...(visited ? { occurred_at: new Date(Math.min(Date.parse(`${visited}T12:00:00+05:30`), Date.now())).toISOString() } : {}),
          details: text.slice(0, 2000),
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
          <p className="text-[13px] leading-5 text-muted-foreground">{signage?.site ? t('subtitle', { org: signage.organisation, site: signage.site }) : signage ? t('subtitleOrg', { org: signage.organisation }) : t('subtitleGeneric', { code })}</p>
        </div>
        {toggle}
      </div>
      {!online ? <FormAlert tone="warning">{t('offline')}</FormAlert> : null}
      {signage ? <NoticeCard signage={signage} lang={lang} /> : null}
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
          <Field label={t('subjectLabel')} hint={t('subjectHint')}>
            {(p) => <Select id={p.id} value={subject} onValueChange={setSubject} options={SUBJECTS.map((v) => ({ value: v, label: t(`subject.${v}`) }))} className="w-full" />}
          </Field>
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
          <p className="text-xs text-muted-foreground">{signage?.grievanceName ? t('altBody', { officer: signage.grievanceName }) : t('altBodyGeneric')}</p>
        </div>
        {WhatsApp}
      </div>
    </div>
  );
}

/** The CCTV notice printed on the poster: who records, why, for how long, and whom to contact. */
function NoticeCard({ signage, lang }: { signage: Signage; lang: 'ta' | 'en' }) {
  const t = useTranslations('privacyIntake');
  return (
    <section aria-labelledby="notice-h" className="grid gap-3 rounded-2xl border border-border bg-surface p-4 sm:p-5" data-testid="privacy-notice">
      <h2 id="notice-h" className="text-[13px] font-semibold">
        {t('notice.title')}
      </h2>
      <dl className="grid gap-3 text-[13px] sm:grid-cols-2">
        <div className="grid gap-1 sm:col-span-2">
          <dt className="flex items-center gap-1.5 text-xs text-faint">
            <Target className="size-3.5" aria-hidden />
            {t('notice.purposes')}
          </dt>
          <dd>
            <ul className="ms-4 list-disc leading-5">
              {signage.purposes.map((p) => (
                <li key={p.en}>{p[lang]}</li>
              ))}
            </ul>
          </dd>
        </div>
        {signage.retentionDays ? (
          <div className="grid gap-1">
            <dt className="flex items-center gap-1.5 text-xs text-faint">
              <Clock3 className="size-3.5" aria-hidden />
              {t('notice.retention')}
            </dt>
            <dd>{t('notice.retentionDays', { days: signage.retentionDays })}</dd>
          </div>
        ) : null}
        {signage.grievanceName || signage.phone || signage.email ? (
          <div className="grid gap-1">
            <dt className="flex items-center gap-1.5 text-xs text-faint">
              <UserRound className="size-3.5" aria-hidden />
              {t('notice.grievance')}
            </dt>
            <dd className="grid gap-0.5">
              {signage.grievanceName ? <span>{signage.grievanceName}</span> : null}
              {signage.phone ? (
                <a href={`tel:${signage.phone}`} className="inline-flex min-h-6 w-fit items-center font-mono text-xs text-primary hover:underline">
                  {signage.phone}
                </a>
              ) : null}
              {signage.email ? (
                <a href={`mailto:${signage.email}`} className="inline-flex min-h-6 w-fit items-center gap-1 break-all text-xs text-primary hover:underline">
                  <Mail className="size-3" aria-hidden />
                  {signage.email}
                </a>
              ) : null}
            </dd>
          </div>
        ) : null}
      </dl>
      {signage.languages.length ? <p className="text-2xs text-faint">{t('notice.languages', { list: signage.languages.map((l) => (l === 'ta' ? 'தமிழ்' : 'English')).join(' · ') })}</p> : null}
    </section>
  );
}

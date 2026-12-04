'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleCheck, Send } from 'lucide-react';
import { ApiError, post } from '@/lib/api/client';
import type { BodyOf, Me, ResponseOf } from '@/lib/api/types';
import { Button } from '@/components/ds/button';
import { Field, Input } from '@/components/ds/input';
import { Select } from '@/components/ds/select';
import { useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { FormAlert } from '@/features/auth-shared-kit/widgets';

type Body = BodyOf<'/support-tickets', 'post'>;
type Category = NonNullable<Body['category']>;
const CATEGORIES: Category[] = ['camera', 'alerts', 'account', 'billing', 'privacy', 'integration', 'bug', 'feature', 'general'];
const PRIORITIES = ['p2', 'p3', 'p4'] as const;

/**
 * POST /support-tickets. The contract has no free-text description yet (only `subject`), so the form keeps the subject
 * descriptive and tells the user support will call back for details (listed as a missing field in the report).
 */
export function SupportForm({ sites, disabled }: { sites: Me['sites']; disabled: boolean }) {
  const t = useTranslations('help.ticket');
  const errMsg = useErrorMessage();
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState<Category>('camera');
  const [priority, setPriority] = useState<(typeof PRIORITIES)[number]>('p3');
  const [site, setSite] = useState<string>('none');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [subjectError, setSubjectError] = useState<string | null>(null);
  const [done, setDone] = useState<ResponseOf<'/support-tickets', 'post'> | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const s = subject.trim();
    if (s.length < 3) return setSubjectError(t('subjectShort'));
    setSubjectError(null);
    setBusy(true);
    try {
      const body: Body = { subject: s, category, priority, channel: 'web', ...(site !== 'none' ? { site_id: site } : {}) };
      setDone(await post('/support-tickets', { body }));
      setSubject('');
    } catch (err) {
      setError(err instanceof ApiError && err.status === 501 ? t('unavailable') : errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="ticket-title" className="rounded-xl border border-border bg-surface p-4 shadow-card" data-testid="support-form">
      <h2 id="ticket-title" className="text-sm font-semibold">
        {t('title')}
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">{t('hint')}</p>
      {done ? (
        <div className="mt-3 grid gap-2" role="status" data-testid="ticket-created">
          <p className="flex items-center gap-2 text-[13px] font-medium text-success">
            <CircleCheck className="size-4" aria-hidden />
            {t('created', { number: done.number ?? '—' })}
          </p>
          {done.sla_due_at ? (
            <p className="text-xs text-muted-foreground">
              {t('sla')} <Time value={done.sla_due_at} mode="short" />
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">{t('callback')}</p>
          <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => setDone(null)}>
            {t('another')}
          </Button>
        </div>
      ) : (
        <form noValidate onSubmit={submit} className="mt-3 grid gap-3" aria-labelledby="ticket-title">
          {error ? <FormAlert>{error}</FormAlert> : null}
          <Field label={t('subject')} hint={t('subjectHint')} error={subjectError ?? undefined}>
            {(p) => <Input {...p} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} disabled={disabled} />}
          </Field>
          <Field label={t('category')}>{(p) => <Select id={p.id} label={t('category')} value={category} onValueChange={setCategory} options={CATEGORIES.map((c) => ({ value: c, label: t(`categories.${c}`) }))} disabled={disabled} />}</Field>
          <Field label={t('priority')}>{(p) => <Select id={p.id} label={t('priority')} value={priority} onValueChange={setPriority} options={PRIORITIES.map((c) => ({ value: c, label: t(`priorities.${c}`) }))} disabled={disabled} />}</Field>
          {sites.length ? (
            <Field label={t('site')}>
              {(p) => <Select id={p.id} label={t('site')} value={site} onValueChange={setSite} options={[{ value: 'none', label: t('noSite') }, ...sites.map((s) => ({ value: s.site_id, label: s.name }))]} disabled={disabled} />}
            </Field>
          ) : null}
          <Button type="submit" loading={busy} disabled={disabled} className="justify-self-start" data-testid="send-ticket">
            <Send aria-hidden />
            {t('send')}
          </Button>
          {disabled ? <p className="text-2xs text-faint">{t('disabled')}</p> : null}
        </form>
      )}
    </section>
  );
}

'use client';
/** Lead form shared by the quick-add sheet, /dealer/leads/new and the lead detail edit tab. */
import Link from 'next/link';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AlertTriangle } from 'lucide-react';
import { DEALER_LEAD_SOURCES, type DealerLead, type DealerLeadCreate } from '@/lib/api/types';
import { emailSchema, normaliseIndianPhone } from '@/lib/validation/auth';
import { Button } from '@/components/ds/button';
import { Field, Input, Textarea } from '@/components/ds/input';
import { cn } from '@/lib/utils';
import { findDuplicate } from '@/features/dealer-shared/model';

export const leadSchema = z
  .object({
    business_name: z.string().trim().min(2, 'min').max(200, 'max'),
    contact_name: z.string().trim().max(200, 'max'),
    phone: z.string().trim().refine((v) => v === '' || normaliseIndianPhone(v) !== null, 'phone'),
    email: z.union([z.literal(''), emailSchema]),
    city: z.string().trim().max(100, 'max'),
    vertical: z.enum(['jewellery', 'logistics', 'other']),
    est_cameras: z.union([z.literal(''), z.coerce.number().int('integer').min(0, 'number').max(100000, 'number')]),
    source: z.enum(DEALER_LEAD_SOURCES),
    next_follow_up_at: z.string(),
    notes: z.string().trim().max(4000, 'max'),
  })
  .refine((v) => v.phone !== '' || v.email !== '', { path: ['phone'], message: 'contactRequired' });
export type LeadValues = z.infer<typeof leadSchema>;

const EMPTY: LeadValues = { business_name: '', contact_name: '', phone: '', email: '', city: '', vertical: 'jewellery', est_cameras: '', source: 'referral', next_follow_up_at: '', notes: '' };

/** `datetime-local` value (IST wall clock) ↔ ISO. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(Date.parse(iso) + 330 * 60_000);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 16);
}
export function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const t = Date.parse(`${v}:00+05:30`);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function valuesOf(l: DealerLead): LeadValues {
  return {
    business_name: l.business_name ?? '',
    contact_name: l.contact_name ?? '',
    phone: l.phone_e164 ? l.phone_e164.replace(/^\+91/, '') : '',
    email: l.email ?? '',
    city: l.city ?? '',
    vertical: l.vertical === 'logistics' || l.vertical === 'other' ? l.vertical : 'jewellery',
    est_cameras: l.est_cameras ?? '',
    source: (DEALER_LEAD_SOURCES as readonly string[]).includes(l.source ?? '') ? (l.source as LeadValues['source']) : 'other',
    next_follow_up_at: toLocalInput(l.next_follow_up_at),
    notes: l.notes ?? '',
  };
}

/** Body for POST /dealer-leads (and, minus `source`-only fields, PATCH). Empty strings become null on edit. */
export function leadBody(v: LeadValues, edit = false): DealerLeadCreate {
  const opt = <T,>(x: T | '' | null) => (x === '' || x === null ? (edit ? null : undefined) : x);
  const body: Record<string, unknown> = {
    business_name: v.business_name.trim(),
    vertical: v.vertical,
    source: v.source,
    contact_name: opt(v.contact_name.trim()),
    phone_e164: opt(v.phone ? normaliseIndianPhone(v.phone) : ''),
    email: opt(v.email),
    city: opt(v.city.trim()),
    est_cameras: v.est_cameras === '' ? (edit ? null : undefined) : Number(v.est_cameras),
    next_follow_up_at: opt(fromLocalInput(v.next_follow_up_at)),
    notes: opt(v.notes.trim()),
  };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  return body as DealerLeadCreate;
}

const nativeSelect =
  'h-9 w-full rounded-md border border-border bg-inset px-2.5 text-[13px] text-foreground outline-none hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50';

export function LeadForm({
  initial,
  existing,
  exceptId,
  onSubmit,
  submitLabel,
  pending,
  compact,
  disabled,
  secondary,
}: {
  initial?: LeadValues;
  existing: readonly DealerLead[];
  exceptId?: string;
  onSubmit: (v: LeadValues) => void;
  submitLabel: string;
  pending?: boolean;
  compact?: boolean;
  disabled?: boolean;
  secondary?: React.ReactNode;
}) {
  const t = useTranslations('leads');
  const td = useTranslations('dealer');
  const tv = useTranslations('validation');
  const form = useForm<LeadValues>({ resolver: zodResolver(leadSchema) as never, defaultValues: initial ?? EMPTY });
  const e = form.formState.errors;
  const err = (k: keyof LeadValues) => (e[k] ? tv(String(e[k]?.message ?? 'required')) : undefined);
  const [name, city] = useWatch({ control: form.control, name: ['business_name', 'city'] });
  const dup = useMemo(() => findDuplicate(existing, name ?? '', city ?? '', exceptId), [existing, name, city, exceptId]);
  const grid = compact ? 'grid gap-4' : 'grid gap-4 sm:grid-cols-2';
  return (
    <form noValidate className={grid} onSubmit={form.handleSubmit(onSubmit)} aria-busy={pending || undefined}>
      <fieldset disabled={disabled} className={cn('contents')}>
        <Field label={t('form.business')} error={err('business_name')} className={compact ? undefined : 'sm:col-span-2'}>
          {(p) => <Input {...p} autoComplete="organization" {...form.register('business_name')} />}
        </Field>
        {dup ? (
          <p role="status" data-testid="lead-duplicate" className={cn('flex items-start gap-2 rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning', !compact && 'sm:col-span-2')}>
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              {t('form.duplicate', { name: dup.business_name ?? '', city: dup.city ?? '—' })}{' '}
              <Link href={`/dealer/leads/${dup.id}`} className="font-medium underline underline-offset-2">{t('form.openExisting')}</Link>
            </span>
          </p>
        ) : null}
        <Field label={td('contactName')} error={err('contact_name')}>{(p) => <Input {...p} autoComplete="name" {...form.register('contact_name')} />}</Field>
        <Field label={td('ownerPhone')} error={err('phone')} hint={td('leadContactHint')}>
          {(p) => <Input {...p} type="tel" inputMode="tel" autoComplete="tel-national" placeholder="98765 43210" leading={<span className="text-xs text-faint">+91</span>} {...form.register('phone')} />}
        </Field>
        <Field label={td('ownerEmail')} error={err('email')}>{(p) => <Input {...p} type="email" autoComplete="email" {...form.register('email')} />}</Field>
        <Field label={td('city')} error={err('city')}>{(p) => <Input {...p} autoComplete="address-level2" {...form.register('city')} />}</Field>
        <Field label={td('vertical')}>
          {(p) => (
            <select {...p} className={nativeSelect} {...form.register('vertical')}>
              {(['jewellery', 'logistics', 'other'] as const).map((v) => <option key={v} value={v}>{td(`leadVerticals.${v}`)}</option>)}
            </select>
          )}
        </Field>
        <Field label={td('estCameras')} error={err('est_cameras')} hint={t('form.camerasHint')}>{(p) => <Input {...p} type="number" min={0} inputMode="numeric" {...form.register('est_cameras')} />}</Field>
        <Field label={td('leadSource')}>
          {(p) => (
            <select {...p} className={nativeSelect} {...form.register('source')}>
              {DEALER_LEAD_SOURCES.map((s) => <option key={s} value={s}>{td(`leadSources.${s}`)}</option>)}
            </select>
          )}
        </Field>
        <Field label={t('form.followUp')} hint={t('form.followUpHint')}>{(p) => <Input {...p} type="datetime-local" {...form.register('next_follow_up_at')} />}</Field>
        <Field label={td('notes')} error={err('notes')} className={compact ? undefined : 'sm:col-span-2'}>{(p) => <Textarea {...p} rows={3} {...form.register('notes')} />}</Field>
      </fieldset>
      <div className={cn('flex flex-wrap items-center justify-end gap-2', !compact && 'sm:col-span-2')}>
        {secondary}
        <Button type="submit" loading={pending} disabled={disabled} data-testid="lead-save">{submitLabel}</Button>
      </div>
    </form>
  );
}

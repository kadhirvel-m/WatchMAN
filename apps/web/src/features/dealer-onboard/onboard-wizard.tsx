'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { startTransition, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, ArrowRight, CheckCircle2, History, Store } from 'lucide-react';
import { ApiError, get, patch, post } from '@/lib/api/client';
import { bodyObject } from '@/lib/api/json';
import { emailSchema, normaliseIndianPhone } from '@/lib/validation/auth';
import { useMe } from '@/components/common/me-context';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ds/card';
import { Checkbox } from '@/components/ds/controls';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stepper } from '@/components/ds/progress';
import { PermissionDenied, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { DefinitionList } from '@/features/dealer-shared/components';
import { useOnline } from '@/features/dealer-shared/queries';

/** tenants.slug from the business name (lowercase, dash-separated, 3–40 chars, random suffix). */
export function slugify(name: string): string {
  const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${base.length >= 2 ? base : 'tenant'}-${suffix}`;
}

export const onboardSchema = z.object({
  business_name: z.string().trim().min(2, 'min').max(100, 'max'),
  vertical: z.enum(['jewellery', 'logistics']),
  city: z.string().trim().min(2, 'min').max(60, 'max'),
  owner_name: z.string().trim().min(2, 'min').max(80, 'max'),
  owner_phone: z.string().trim().refine((v) => normaliseIndianPhone(v) !== null, 'phone'),
  owner_email: z.union([z.literal(''), emailSchema]),
  gstin: z.string().trim().toUpperCase().refine((v) => v === '' || /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v), 'gstin'),
  consent: z.literal(true, { error: 'consentConfirm' }),
});

const wizardSchema = onboardSchema.extend({
  slug: z.string().trim().regex(/^[a-z0-9-]{3,40}$/, 'invalidFormat'),
  locale: z.enum(['ta', 'en']),
  cameras: z.union([z.literal(''), z.coerce.number().int('integer').min(1, 'min').max(256, 'max')]),
  notes: z.string().max(1000, 'max'),
});
type V = z.infer<typeof wizardSchema>;
const STEPS = [
  ['business_name', 'vertical', 'city', 'gstin', 'slug'],
  ['owner_name', 'owner_phone', 'owner_email', 'locale'],
  ['cameras', 'notes'],
  ['consent'],
] as const satisfies readonly (readonly (keyof V)[])[];
const DRAFT = 'wm.dealer.onboard.draft';
const nativeSelect = 'h-9 w-full rounded-md border border-border bg-inset px-2.5 text-[13px] text-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring';
const EMPTY: V = { business_name: '', vertical: 'jewellery', city: '', gstin: '', slug: '', owner_name: '', owner_phone: '', owner_email: '', locale: 'ta', cameras: '', notes: '', consent: false as unknown as true };

export function DealerOnboard() {
  const t = useTranslations('onboardCustomer');
  const td = useTranslations('dealer');
  const tv = useTranslations('validation');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const { can } = useMe();
  const online = useOnline();
  const params = useSearchParams();
  const leadId = params.get('lead');
  const [step, setStep] = useState(0);
  const [resumed, setResumed] = useState<string | null>(null);
  const form = useForm<V>({ resolver: zodResolver(wizardSchema) as never, defaultValues: EMPTY, mode: 'onTouched' });
  const e = form.formState.errors;
  const values = useWatch({ control: form.control }) as V;
  const loaded = useRef(false);

  const lead = useQuery({ queryKey: ['dealer-leads', 'one', leadId], queryFn: () => get('/dealer-leads/{id}', { params: { id: leadId ?? '' } }), enabled: Boolean(leadId) });

  // Resume a saved draft (or prefill from the lead being converted).
  useEffect(() => {
    if (loaded.current) return;
    if (leadId && !lead.data) return;
    loaded.current = true;
    try {
      const raw = localStorage.getItem(DRAFT);
      if (raw && !leadId) {
        const d = JSON.parse(raw) as { values: Partial<V>; step: number; at: string };
        form.reset({ ...EMPTY, ...d.values, consent: false as unknown as true });
        startTransition(() => {
          setStep(Math.min(Math.max(0, d.step), 2));
          setResumed(d.at);
        });
        return;
      }
    } catch { /* ignore corrupt draft */ }
    if (lead.data) {
      const l = lead.data;
      form.reset({ ...EMPTY, business_name: l.business_name ?? '', city: l.city ?? '', vertical: l.vertical === 'logistics' ? 'logistics' : 'jewellery', owner_name: l.contact_name ?? '', owner_phone: l.phone_e164?.replace(/^\+91/, '') ?? '', owner_email: l.email ?? '', cameras: l.est_cameras ?? '', notes: l.notes ?? '', slug: slugify(l.business_name ?? '') });
    }
  }, [lead.data, leadId, form]);

  // Autosave the draft.
  useEffect(() => {
    if (!loaded.current || !values.business_name) return;
    const id = setTimeout(() => {
      try { localStorage.setItem(DRAFT, JSON.stringify({ values: { ...values, consent: false }, step, at: new Date().toISOString() })); } catch { /* quota / blocked */ }
    }, 400);
    return () => clearTimeout(id);
  }, [values, step]);

  const discard = () => {
    try { localStorage.removeItem(DRAFT); } catch { /* blocked */ }
    form.reset(EMPTY);
    setStep(0);
    setResumed(null);
  };

  const m = useMutation({
    mutationFn: async (v: V) => {
      const tenant = await post('/tenants', {
        body: {
          name: v.business_name.trim(),
          slug: v.slug,
          vertical: v.vertical,
          default_locale: v.locale,
          timezone: 'Asia/Kolkata',
          state_code: v.gstin ? v.gstin.slice(0, 2) : '33',
          billing_address: bodyObject({ city: v.city.trim() }),
          ...(v.gstin ? { gstin: v.gstin } : {}),
          owner: { full_name: v.owner_name.trim(), phone_e164: normaliseIndianPhone(v.owner_phone)!, ...(v.owner_email ? { email: v.owner_email } : {}) },
        },
      });
      if (leadId) await patch('/dealer-leads/{id}', { params: { id: leadId }, body: { status: 'won', converted_tenant_id: tenant.id ?? null } }).catch(() => null);
      return tenant;
    },
    onSuccess: () => {
      try { localStorage.removeItem(DRAFT); } catch { /* blocked */ }
      void qc.invalidateQueries({ queryKey: ['tenants'] });
      void qc.invalidateQueries({ queryKey: ['dealer-leads'] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        form.setError('slug', { message: 'slugTaken' });
        setStep(0);
        toast.error(t('slugTaken'));
      } else toast.error(errMsg(err));
    },
  });

  if (!can('dealer:onboard')) return (<><PageHeader title={td('onboardTitle')} /><PermissionDenied /></>);

  if (m.isSuccess) {
    return (
      <>
        <PageHeader title={td('onboardTitle')} />
        <Card className="mx-auto max-w-2xl">
          <CardContent className="grid justify-items-center gap-3 py-10 text-center">
            <CheckCircle2 className="size-10 text-success" aria-hidden />
            <p role="status" className="text-lg font-semibold">{td('onboarded', { name: m.data.name ?? '' })}</p>
            <p className="max-w-md text-sm text-muted-foreground">{td('onboardedHint')}</p>
            <ol className="mt-2 grid gap-1.5 text-start text-[13px]">
              <li>1. {t('next.invite')}</li>
              <li>2. {t('next.survey')}</li>
              <li>3. {t('next.shadow')}</li>
            </ol>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <Link href={`/dealer/customers/${m.data.id}`} className={buttonVariants({ size: 'sm' })}><Store aria-hidden /> {t('openCustomer')}</Link>
              <Button size="sm" variant="secondary" onClick={() => { m.reset(); discard(); }}>{td('onboardAnother')}</Button>
            </div>
          </CardContent>
        </Card>
      </>
    );
  }

  const err = (k: keyof V) => (e[k] ? (e[k]?.message === 'slugTaken' ? t('slugTaken') : tv(String(e[k]?.message ?? 'required'), { max: 0 })) : undefined);
  const next = async () => {
    const ok = await form.trigger([...STEPS[step]!] as (keyof V)[]);
    if (ok) setStep((s) => Math.min(3, s + 1));
  };
  const steps = (['business', 'owner', 'site', 'review'] as const).map((s) => ({ id: s, label: t(`steps.${s}`) }));

  return (
    <>
      <PageHeader title={td('onboardTitle')} description={td('onboardSubtitle')} />
      {resumed ? (
        <div role="status" data-testid="onboard-resumed" className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-info/30 bg-info-bg px-3 py-2 text-[13px] text-info">
          <History className="size-4" aria-hidden />
          <span className="flex-1">{t('resumed')}</span>
          <Button size="xs" variant="ghost" onClick={discard}>{t('discard')}</Button>
        </div>
      ) : null}
      {leadId && lead.data ? <p role="status" className="mb-4 text-[13px] text-muted-foreground">{t('fromLead', { name: lead.data.business_name ?? '' })}</p> : null}
      <Card className="mx-auto max-w-3xl">
        <CardHeader title={t(`steps.${steps[step]!.id}`)} description={t(`stepHints.${steps[step]!.id}`)} />
        <CardContent className="grid gap-5">
          <Stepper steps={steps} current={step} label={t('progress')} />
          <form id="onboard" noValidate onSubmit={form.handleSubmit((v) => m.mutate(v))} className="grid gap-4 sm:grid-cols-2">
            {step === 0 ? (
              <>
                <Field label={td('business')} error={err('business_name')} className="sm:col-span-2">
                  {(p) => <Input {...p} {...form.register('business_name', { onBlur: (ev) => { if (!form.getValues('slug') && ev.target.value.trim().length >= 2) form.setValue('slug', slugify(ev.target.value)); } })} />}
                </Field>
                <Field label={td('vertical')}>{(p) => <select {...p} className={nativeSelect} {...form.register('vertical')}><option value="jewellery">{t('verticals.jewellery')}</option><option value="logistics">{t('verticals.logistics')}</option></select>}</Field>
                <Field label={td('city')} error={err('city')}>{(p) => <Input {...p} {...form.register('city')} />}</Field>
                <Field label={td('gstin')} error={err('gstin')}>{(p) => <Input {...p} autoCapitalize="characters" placeholder="33ABCDE1234F1Z5" {...form.register('gstin')} />}</Field>
                <Field label={t('slug')} hint={t('slugHint')} error={err('slug')}>{(p) => <Input {...p} className="font-mono" {...form.register('slug')} />}</Field>
              </>
            ) : null}
            {step === 1 ? (
              <>
                <Field label={td('ownerName')} error={err('owner_name')}>{(p) => <Input {...p} autoComplete="name" {...form.register('owner_name')} />}</Field>
                <Field label={td('ownerPhone')} hint={td('ownerPhoneHint')} error={err('owner_phone')}>{(p) => <Input {...p} type="tel" {...form.register('owner_phone')} />}</Field>
                <Field label={td('ownerEmail')} error={err('owner_email')}>{(p) => <Input {...p} type="email" {...form.register('owner_email')} />}</Field>
                <Field label={t('locale')} hint={t('localeHint')}>{(p) => <select {...p} className={nativeSelect} {...form.register('locale')}><option value="ta">தமிழ்</option><option value="en">English</option></select>}</Field>
              </>
            ) : null}
            {step === 2 ? (
              <>
                <Field label={t('cameras')} hint={t('camerasHint')} error={err('cameras')}>{(p) => <Input {...p} type="number" min={1} {...form.register('cameras')} />}</Field>
                <p className="self-end text-xs text-muted-foreground">{t('surveyNote')}</p>
                <Field label={td('notes')} error={err('notes')} className="sm:col-span-2">{(p) => <Textarea {...p} rows={3} placeholder={t('notesPlaceholder')} {...form.register('notes')} />}</Field>
              </>
            ) : null}
            {step === 3 ? (
              <>
                <div className="sm:col-span-2">
                  <DefinitionList
                    items={[
                      { label: td('business'), value: values.business_name },
                      { label: td('vertical'), value: t(`verticals.${values.vertical}`) },
                      { label: td('city'), value: values.city },
                      { label: 'GSTIN', value: values.gstin || null },
                      { label: td('ownerName'), value: values.owner_name },
                      { label: td('ownerPhone'), value: values.owner_phone },
                      { label: t('locale'), value: values.locale === 'ta' ? 'தமிழ்' : 'English' },
                      { label: t('cameras'), value: values.cameras === '' ? null : String(values.cameras) },
                    ]}
                  />
                </div>
                <div className="grid gap-1 sm:col-span-2">
                  <label className="flex items-start gap-2 text-[13px]">
                    <Checkbox checked={values.consent === true} onCheckedChange={(c) => form.setValue('consent', (c === true) as true, { shouldValidate: true })} className="mt-0.5" />
                    <span>{td('consentAffirm')}</span>
                  </label>
                  {e.consent ? <p role="alert" className="text-xs text-destructive">{tv('consentConfirm')}</p> : null}
                </div>
              </>
            ) : null}
          </form>
        </CardContent>
        <CardFooter className="justify-between">
          <Button variant="ghost" size="sm" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0}><ArrowLeft className="rtl:rotate-180" aria-hidden /> {t('back')}</Button>
          {step < 3 ? (
            <Button size="sm" onClick={() => void next()} data-testid="onboard-next">{t('next.label')} <ArrowRight className="rtl:rotate-180" aria-hidden /></Button>
          ) : (
            <Button size="sm" type="submit" form="onboard" loading={m.isPending} disabled={!online} data-testid="onboard-submit">{td('createCustomer')}</Button>
          )}
        </CardFooter>
      </Card>
      <p className="mx-auto mt-3 max-w-3xl text-xs text-faint">{t('draftNote')}</p>
    </>
  );
}

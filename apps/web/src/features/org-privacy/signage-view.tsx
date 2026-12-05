'use client';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Download, Printer, QrCode, Video } from 'lucide-react';
import { post } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import { normaliseIndianPhone } from '@/lib/validation/auth';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { openSignedUrl } from '@/components/common/document-button';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Checkbox } from '@/components/ds/controls';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { SegmentedControl } from '@/components/ds/tabs';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useRetention, useTenant } from '@/features/org-shared/queries';
import { StandingBanner } from '@/features/org-shared/standing';
import { formatPhone, isNotImplemented, useFieldError } from '@/features/org-shared/ui';
import { PrivacyNav } from './shared';

const schema = z
  .object({
    site_id: z.string().min(1, 'required'),
    size: z.enum(['A4', 'A3']),
    en: z.boolean(),
    ta: z.boolean(),
    grievance_name: z.string().trim().min(2, 'min').max(120, 'max'),
    grievance_email: z.union([z.literal(''), z.string().trim().pipe(z.email('email'))]),
    grievance_phone: z.string().trim(),
  })
  .superRefine((v, ctx) => {
    if (!v.en && !v.ta) ctx.addIssue({ code: 'custom', path: ['ta'], message: 'required' });
    if (!v.grievance_email && !v.grievance_phone) ctx.addIssue({ code: 'custom', path: ['grievance_phone'], message: 'contactRequired' });
    if (v.grievance_phone && !normaliseIndianPhone(v.grievance_phone)) ctx.addIssue({ code: 'custom', path: ['grievance_phone'], message: 'phone' });
  });
type SignForm = z.infer<typeof schema>;

export function SignageView() {
  const t = useTranslations('privacyKit');
  const n = useTranslations('privacyKit.notice');
  const fe = useFieldError();
  const errMsg = useErrorMessage();
  const { me } = useMe();
  const sites = useSites();
  const tenant = useTenant(me.active_tenant_id);
  const retention = useRetention(me.active_tenant_id);
  const [result, setResult] = useState<{ pdf_url: string; qr_url: string; intake_code: string } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const form = useForm<SignForm>({ resolver: zodResolver(schema), defaultValues: { site_id: '', size: 'A4', en: true, ta: true, grievance_name: '', grievance_email: '', grievance_phone: '' } });
  const e = form.formState.errors;
  const v = useWatch({ control: form.control }) as SignForm;
  const site = (sites.data ?? []).find((s) => s.id === v.site_id);
  const days = retention.data?.retention_days ?? 30;
  const business = tenant.data?.name ?? me.tenants?.find((x) => x.id === me.active_tenant_id)?.name ?? '';
  const contact = [v.grievance_name, v.grievance_phone ? formatPhone(normaliseIndianPhone(v.grievance_phone) ?? v.grievance_phone) : '', v.grievance_email].filter(Boolean).join(' · ');

  const gen = useMutation({
    mutationFn: (f: SignForm) =>
      post('/privacy/signage', {
        body: {
          site_id: f.site_id,
          size: f.size,
          languages: [...(f.ta ? (['ta'] as const) : []), ...(f.en ? (['en'] as const) : [])],
          grievance_name: f.grievance_name,
          ...(f.grievance_email ? { grievance_email: f.grievance_email } : {}),
          ...(f.grievance_phone ? { grievance_phone: normaliseIndianPhone(f.grievance_phone) ?? f.grievance_phone } : {}),
        },
      }),
    onSuccess: (r) => {
      setResult(r);
      setUnavailable(false);
      toast.success(t('generated', { code: r.intake_code }));
    },
    onError: (err) => (isNotImplemented(err) ? setUnavailable(true) : toast.error(errMsg(err))),
  });

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <PrivacyNav />
      <div className="grid gap-5 xl:grid-cols-[24rem_1fr]">
        <Card className="print:hidden">
          <CardHeader title={t('settings')} description={t('settingsHint')} />
          <CardContent>
            <form noValidate onSubmit={form.handleSubmit((f) => gen.mutate(f))} className="grid gap-4">
              <Field label={t('site')} error={fe(e.site_id)}>
                {(p) => <Controller control={form.control} name="site_id" render={({ field }) => <Select id={p.id} value={field.value || undefined} onValueChange={field.onChange} placeholder={t('sitePlaceholder')} options={(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))} />} />}
              </Field>
              <Controller control={form.control} name="size" render={({ field }) => <SegmentedControl label={t('size')} value={field.value} onValueChange={field.onChange} options={[{ value: 'A4', label: 'A4' }, { value: 'A3', label: 'A3' }]} />} />
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-[13px] font-medium">{t('languages')}</legend>
                {(['ta', 'en'] as const).map((l) => (
                  <Controller key={l} control={form.control} name={l} render={({ field }) => (
                    <label className="flex items-center gap-2 text-[13px]">
                      <Checkbox checked={field.value} onCheckedChange={(c) => field.onChange(c === true)} />
                      {t(`lang.${l}`)}
                    </label>
                  )} />
                ))}
                {e.ta ? <p role="alert" className="text-xs text-destructive">{t('pickLanguage')}</p> : null}
              </fieldset>
              <Field label={t('officer')} hint={t('officerHint')} error={fe(e.grievance_name)}>{(p) => <Input {...p} {...form.register('grievance_name')} />}</Field>
              <Field label={t('phone')} error={fe(e.grievance_phone)}>{(p) => <Input {...p} type="tel" leading={<span className="text-xs">+91</span>} {...form.register('grievance_phone')} />}</Field>
              <Field label={t('email')} error={fe(e.grievance_email)}>{(p) => <Input {...p} type="email" {...form.register('grievance_email')} />}</Field>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" loading={gen.isPending} data-testid="generate-signage">
                  <QrCode aria-hidden />
                  {t('generate')}
                </Button>
                <Button type="button" variant="secondary" onClick={() => window.print()}>
                  <Printer aria-hidden />
                  {t('print')}
                </Button>
              </div>
              {unavailable ? <p role="status" className="rounded-md border border-gold/30 bg-gold-muted px-3 py-2 text-xs text-gold">{t('unavailable')}</p> : null}
              {result ? (
                <div className="grid gap-2 rounded-lg border border-border p-3 text-xs" role="status">
                  <span>{t('intakeCode')} <span className="font-mono font-semibold">{result.intake_code}</span></span>
                  <Button size="sm" variant="outline" onClick={() => openSignedUrl(result.pdf_url, `cctv-notice-${v.size}.pdf`)}>
                    <Download aria-hidden />
                    {t('downloadPdf', { size: v.size })}
                  </Button>
                </div>
              ) : null}
            </form>
          </CardContent>
        </Card>

        <div className="grid content-start gap-2">
          <div className="flex items-center gap-2 text-xs text-faint print:hidden">
            {t('preview')} <Badge size="sm" tone="outline">{v.size}</Badge>
          </div>
          <article
            aria-label={t('preview')}
            data-testid="signage-preview"
            className={cn('mx-auto w-full overflow-hidden rounded-lg border-4 border-[#111] bg-[#ffd400] p-6 text-[#111] shadow-pop sm:p-8', v.size === 'A3' ? 'max-w-[44rem]' : 'max-w-[34rem]')}
          >
            <div className="flex items-start gap-4">
              <span aria-hidden className="grid size-14 shrink-0 place-items-center rounded-full bg-[#111] text-[#ffd400]">
                <Video className="size-8" />
              </span>
              <div className="min-w-0">
                {v.ta ? <h2 className="text-2xl font-extrabold leading-tight" lang="ta">{n('ta.heading')}</h2> : null}
                {v.en ? <h2 className={cn('font-extrabold leading-tight', v.ta ? 'text-lg' : 'text-2xl')} lang="en">{n('en.heading')}</h2> : null}
              </div>
            </div>
            <p className="mt-4 text-base font-semibold">{business}{site ? ` — ${site.name}` : ''}</p>
            <div className={cn('mt-3 grid gap-4', v.ta && v.en && 'sm:grid-cols-2')}>
              {(['ta', 'en'] as const).filter((l) => v[l]).map((l) => (
                <div key={l} lang={l} className="grid content-start gap-1.5 text-[13px] leading-snug">
                  <p><strong>{n(`${l}.purposeLabel`)}</strong> {n(`${l}.purpose`)}</p>
                  <p><strong>{n(`${l}.retentionLabel`)}</strong> {n(`${l}.retention`, { days })}</p>
                  <p><strong>{n(`${l}.rightsLabel`)}</strong> {n(`${l}.rights`)}</p>
                  <p><strong>{n(`${l}.contactLabel`)}</strong> {contact || '—'}</p>
                </div>
              ))}
            </div>
            <div className="mt-5 flex items-end justify-between gap-4 border-t-2 border-[#111] pt-4">
              <p className="text-xs font-medium">
                {v.ta ? <span lang="ta" className="block">{n('ta.scan')}</span> : null}
                {v.en ? <span lang="en" className="block">{n('en.scan')}</span> : null}
                {result ? <span className="mt-1 block font-mono">{result.intake_code}</span> : null}
              </p>
              {result?.qr_url ? (
                // eslint-disable-next-line @next/next/no-img-element -- signed QR image from the gateway
                <img src={result.qr_url} alt={t('qrAlt')} className="size-24 bg-white p-1" />
              ) : (
                <span className="grid size-24 shrink-0 place-items-center border-2 border-dashed border-[#111] text-center text-2xs">{t('qrPending')}</span>
              )}
            </div>
          </article>
          <p className="text-center text-xs text-faint print:hidden">{t('dpdpNote')}</p>
        </div>
      </div>
    </div>
  );
}

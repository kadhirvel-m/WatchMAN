'use client';
import { useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, Building2, CreditCard, UserRound } from 'lucide-react';
import { ApiError, post } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import { formatPaise } from '@/lib/utils';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { useErrorMessage } from '@/components/ds/states';
import { useMe } from '@/components/common/me-context';
import { NativeSelect, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { useAllDealers, useAllPlans } from '@/features/admin-shared/queries';
import { SLUG_RE, optionalEmail, optionalGstin, optionalPhone, slugify, stateFromGstin, toE164 } from '@/features/admin-shared/validation';

export const customerSchema = z
  .object({
    name: z.string().trim().min(2, 'required').max(120, 'tooLong'),
    slug: z.string().trim().regex(SLUG_RE, 'slug'),
    vertical: z.enum(['jewellery', 'logistics', 'both']),
    legal_name: z.string().trim().max(200, 'tooLong'),
    gstin: optionalGstin,
    billing_email: optionalEmail,
    default_locale: z.enum(['en', 'ta']),
    dealer_id: z.string(),
    shadow_days: z.coerce.number<string | number>().int('shadow').min(0, 'shadow').max(30, 'shadow'),
    owner_name: z.string().trim().min(2, 'required').max(120, 'tooLong'),
    owner_email: optionalEmail,
    owner_phone: optionalPhone,
    plan_id: z.string(),
    quantity: z.coerce.number<string | number>().int('quantity').min(1, 'quantity').max(500, 'quantity'),
  })
  .refine((v) => v.owner_email !== '' || v.owner_phone !== '', { path: ['owner_phone'], message: 'contact' });
export type CustomerForm = z.input<typeof customerSchema>;

export function CustomerNew() {
  const t = useTranslations('customers.create');
  const tk = useTranslations('adminKit');
  const tc = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const { can } = useMe();
  const plans = useAllPlans();
  const dealers = useAllDealers();
  const slugTouched = useRef(false);
  const form = useForm<CustomerForm, unknown, z.output<typeof customerSchema>>({
    resolver: zodResolver(customerSchema),
    defaultValues: { name: '', slug: '', vertical: 'jewellery', legal_name: '', gstin: '', billing_email: '', default_locale: 'ta', dealer_id: '', shadow_days: 14, owner_name: '', owner_email: '', owner_phone: '', plan_id: '', quantity: 8 },
  });
  const name = useWatch({ control: form.control, name: 'name' });
  const vertical = useWatch({ control: form.control, name: 'vertical' });
  const planId = useWatch({ control: form.control, name: 'plan_id' });
  const qty = Number(useWatch({ control: form.control, name: 'quantity' })) || 0;
  useEffect(() => {
    if (!slugTouched.current) form.setValue('slug', slugify(name));
  }, [name, form]);
  const planOptions = useMemo(() => (plans.data ?? []).filter((p) => p.active !== false && (vertical === 'both' || !p.vertical || p.vertical === vertical || p.vertical === 'both')), [plans.data, vertical]);
  const plan = planOptions.find((p) => p.id === planId);

  const m = useMutation({
    mutationFn: async (v: z.output<typeof customerSchema>) => {
      const tenant = await post('/tenants', {
        body: {
          name: v.name,
          slug: v.slug,
          vertical: v.vertical,
          default_locale: v.default_locale,
          shadow_days: v.shadow_days,
          ...(v.legal_name ? { legal_name: v.legal_name } : {}),
          ...(v.gstin ? { gstin: v.gstin, state_code: stateFromGstin(v.gstin) } : {}),
          ...(v.billing_email ? { billing_email: v.billing_email } : {}),
          ...(v.dealer_id ? { dealer_id: v.dealer_id } : {}),
          owner: { full_name: v.owner_name, ...(v.owner_email ? { email: v.owner_email } : {}), ...(v.owner_phone ? { phone_e164: toE164(v.owner_phone) } : {}) },
        },
      });
      if (v.plan_id && tenant.id) {
        const start = new Date();
        const end = new Date(start.getTime() + 30 * 86_400_000);
        await post('/subscriptions', {
          body: { tenant_id: tenant.id, plan_id: v.plan_id, quantity: v.quantity, status: 'trialing', current_period_start: start.toISOString(), current_period_end: end.toISOString(), trial_end: end.toISOString(), ...(v.dealer_id ? { dealer_id: v.dealer_id } : {}) },
        });
      }
      return tenant;
    },
    onSuccess: (x) => {
      void qc.invalidateQueries({ queryKey: ['tenants'] });
      void qc.invalidateQueries({ queryKey: ['subscriptions'] });
      toast.success(t('created', { name: x.name ?? '' }));
      router.push(`/admin/tenants/${x.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) form.setError('slug', { message: 'slugTaken' });
      else toast.error(errMsg(e));
    },
  });
  const err = (k: keyof CustomerForm) => {
    const msg = form.formState.errors[k]?.message;
    return msg ? t(`errors.${msg}`) : undefined;
  };
  const r = form.register;
  const disabled = !online || !can('admin:tenants');

  return (
    <div data-testid="customer-new">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <Link href="/admin/tenants" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            <ArrowLeft aria-hidden className="rtl:rotate-180" />
            {tk('back')}
          </Link>
        }
      />
      <WriteGuard canWrite={can('admin:tenants')} className="mb-4" />
      <form noValidate onSubmit={form.handleSubmit((v) => m.mutate(v))} className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_20rem]">
        <div className="grid gap-4">
          <Card>
            <CardHeader title={t('business')} icon={<Building2 />} />
            <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={t('name')} error={err('name')} className="sm:col-span-2">
                {(p) => <Input {...p} {...r('name')} autoComplete="organization" />}
              </Field>
              <Field label={t('slug')} hint={t('slugHint')} error={err('slug')}>
                {(p) => <Input {...p} {...r('slug', { onChange: () => (slugTouched.current = true) })} leading={<span className="text-xs text-faint">wm/</span>} />}
              </Field>
              <Field label={t('vertical')}>
                {(p) => (
                  <NativeSelect {...p} {...r('vertical')}>
                    <option value="jewellery">{tk('vertical.jewellery')}</option>
                    <option value="logistics">{tk('vertical.logistics')}</option>
                    <option value="both">{t('both')}</option>
                  </NativeSelect>
                )}
              </Field>
              <Field label={t('legalName')} error={err('legal_name')}>
                {(p) => <Input {...p} {...r('legal_name')} />}
              </Field>
              <Field label={t('gstin')} hint={t('gstinHint')} error={err('gstin')}>
                {(p) => <Input {...p} {...r('gstin')} className="uppercase" maxLength={15} />}
              </Field>
              <Field label={t('billingEmail')} error={err('billing_email')}>
                {(p) => <Input {...p} type="email" {...r('billing_email')} />}
              </Field>
              <Field label={t('locale')}>
                {(p) => (
                  <NativeSelect {...p} {...r('default_locale')}>
                    <option value="ta">தமிழ்</option>
                    <option value="en">English</option>
                  </NativeSelect>
                )}
              </Field>
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('owner')} description={t('ownerHint')} icon={<UserRound />} />
            <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={t('ownerName')} error={err('owner_name')} className="sm:col-span-2">
                {(p) => <Input {...p} {...r('owner_name')} autoComplete="name" />}
              </Field>
              <Field label={t('ownerEmail')} error={err('owner_email')}>
                {(p) => <Input {...p} type="email" {...r('owner_email')} />}
              </Field>
              <Field label={t('ownerPhone')} hint={t('phoneHint')} error={err('owner_phone')}>
                {(p) => <Input {...p} type="tel" inputMode="tel" {...r('owner_phone')} leading={<span className="text-xs text-faint">+91</span>} />}
              </Field>
            </CardContent>
          </Card>
        </div>
        <div className="grid content-start gap-4">
          <Card>
            <CardHeader title={t('commercial')} icon={<CreditCard />} />
            <CardContent className="grid gap-4">
              <Field label={t('plan')} hint={t('planHint')}>
                {(p) => (
                  <NativeSelect {...p} {...r('plan_id')}>
                    <option value="">{t('noPlan')}</option>
                    {planOptions.map((x) => (
                      <option key={x.id} value={x.id ?? ''}>
                        {pickLocale(x.name, locale)} · {formatPaise(x.price_paise ?? 0, locale)}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </Field>
              <Field label={t('quantity')} error={err('quantity')}>
                {(p) => <Input {...p} type="number" min={1} max={500} inputMode="numeric" {...r('quantity')} />}
              </Field>
              <Field label={t('dealer')}>
                {(p) => (
                  <NativeSelect {...p} {...r('dealer_id')}>
                    <option value="">{t('direct')}</option>
                    {(dealers.data ?? []).filter((d) => d.status !== 'suspended').map((d) => (
                      <option key={d.id} value={d.id ?? ''}>
                        {d.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </Field>
              <Field label={t('shadowDays')} hint={t('shadowHint')} error={err('shadow_days')}>
                {(p) => <Input {...p} type="number" min={0} max={30} inputMode="numeric" {...r('shadow_days')} />}
              </Field>
              <div className="rounded-lg bg-surface-2 p-3 text-xs" aria-live="polite">
                <p className="text-muted-foreground">{t('estimate')}</p>
                <p className="tabular mt-1 text-lg font-semibold text-foreground">{plan ? formatPaise((plan.price_paise ?? 0) * qty, locale) : '—'}</p>
                <p className="text-faint">{t('estimateHint')}</p>
              </div>
            </CardContent>
          </Card>
          <div className="flex gap-2">
            <Link href="/admin/tenants" className={buttonVariants({ variant: 'secondary', className: 'flex-1' })}>
              {tc('cancel')}
            </Link>
            <Button type="submit" className="flex-1" loading={m.isPending} disabled={disabled} data-testid="customer-create">
              {t('submit')}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}

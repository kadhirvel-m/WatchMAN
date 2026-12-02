'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { CheckCircle2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { asRecord, asString, bodyObject } from '@/lib/api/json';
import { emailSchema, normaliseIndianPhone } from '@/lib/validation/auth';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Stat } from '@/components/common/stat';
import { Time } from '@/components/common/time';
import { formatPaise } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';

export function DealerCustomers() {
  const t = useTranslations('dealer');
  const ta = useTranslations('admin.tenants');
  const q = useQuery({ queryKey: ['dealer', 'customers'], queryFn: api.dealer.customers, select: (p) => p.items });
  return (
    <>
      <PageHeader title={t('customersTitle')} description={t('customersSubtitle')} />
      <QueryView query={q} rows={4} empty={<EmptyState title={t('noCustomers')} />}>
        {(xs) => (
          <>
            <div className="mb-4 grid gap-3 sm:grid-cols-3">
              <Stat label={t('customers')} value={xs.length} />
              <Stat label={t('activeCustomers')} value={xs.filter((c) => c.status === 'active').length} />
              <Stat label={t('inShadow')} value={xs.filter((c) => c.status === 'shadow').length} />
            </div>
            <Table label={t('customersTitle')}>
              <THead><TR><TH>{t('business')}</TH><TH>{t('vertical')}</TH><TH>{t('city')}</TH><TH>{t('status')}</TH><TH>{t('since')}</TH></TR></THead>
              <TBody>
                {xs.map((c) => (
                  <TR key={c.id}>
                    <TD className="font-medium">{c.name}</TD>
                    <TD>{ta.has(`verticals.${c.vertical}`) ? ta(`verticals.${c.vertical}`) : c.vertical}</TD>
                    <TD>{asString(asRecord(c.settings).city) || asString(asRecord(c.billing_address).city) || '—'}</TD>
                    <TD><Badge tone={c.status === 'active' ? 'success' : c.status === 'shadow' ? 'info' : 'warning'}>{ta.has(`statuses.${c.status}`) ? ta(`statuses.${c.status}`) : c.status}</Badge></TD>
                    <TD><Time value={c.created_at ?? null} mode="date" /></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </>
        )}
      </QueryView>
    </>
  );
}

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

export function DealerOnboard() {
  const t = useTranslations('dealer');
  const ta = useTranslations('admin.tenants');
  const tv = useTranslations('validation');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  type V = z.infer<typeof onboardSchema>;
  const form = useForm<V>({ resolver: zodResolver(onboardSchema) as never, defaultValues: { business_name: '', vertical: 'jewellery', city: '', owner_name: '', owner_phone: '', owner_email: '', gstin: '', consent: false as unknown as true } });
  const e = form.formState.errors;
  const m = useMutation({
    // POST /tenants — the gateway links the new tenant to the calling dealer and starts it in shadow mode.
    mutationFn: (v: V) =>
      api.dealer.onboard({
        name: v.business_name.trim(),
        slug: slugify(v.business_name),
        vertical: v.vertical,
        default_locale: 'ta',
        timezone: 'Asia/Kolkata',
        state_code: v.gstin ? v.gstin.slice(0, 2) : '33',
        billing_address: bodyObject({ city: v.city.trim() }),
        ...(v.gstin ? { gstin: v.gstin } : {}),
        owner: { full_name: v.owner_name.trim(), phone_e164: normaliseIndianPhone(v.owner_phone)!, ...(v.owner_email ? { email: v.owner_email } : {}) },
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['dealer', 'customers'] }),
    onError: (err) => toast.error(errMsg(err)),
  });
  if (m.isSuccess) {
    return (
      <>
        <PageHeader title={t('onboardTitle')} />
        <Card><CardContent className="grid justify-items-center gap-3 py-10 text-center">
          <CheckCircle2 className="size-10 text-success" aria-hidden />
          <p role="status" className="text-lg font-semibold">{t('onboarded', { name: m.data.name ?? '' })}</p>
          <p className="max-w-md text-sm text-muted-foreground">{t('onboardedHint')}</p>
          <Button onClick={() => { m.reset(); form.reset(); }}>{t('onboardAnother')}</Button>
        </CardContent></Card>
      </>
    );
  }
  const err = (k: keyof V, n?: number) => (e[k] ? tv(String(e[k]?.message ?? 'required'), { n: n ?? 0, max: 256 }) : undefined);
  return (
    <>
      <PageHeader title={t('onboardTitle')} description={t('onboardSubtitle')} />
      <Card className="max-w-3xl">
        <CardContent className="pt-4">
          <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
            <Field label={t('business')} required error={err('business_name', 2)}><Input {...form.register('business_name')} /></Field>
            <Field label={t('vertical')}>
              <Select {...form.register('vertical')}>
                <option value="jewellery">{ta('verticals.jewellery')}</option>
                <option value="logistics">{ta('verticals.logistics')}</option>
              </Select>
            </Field>
            <Field label={t('city')} required error={err('city', 2)}><Input {...form.register('city')} /></Field>
            <Field label={t('gstin')} error={err('gstin')}><Input {...form.register('gstin')} autoCapitalize="characters" placeholder="33ABCDE1234F1Z5" /></Field>
            <Field label={t('ownerName')} required error={err('owner_name', 2)}><Input {...form.register('owner_name')} /></Field>
            <Field label={t('ownerPhone')} required error={err('owner_phone')} description={t('ownerPhoneHint')}><Input type="tel" {...form.register('owner_phone')} /></Field>
            <Field label={t('ownerEmail')} error={err('owner_email')}><Input type="email" {...form.register('owner_email')} /></Field>
            <div className="grid gap-1 sm:col-span-2">
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" {...form.register('consent')} />
                <span>{t('consentAffirm')}</span>
              </label>
              {e.consent ? <p role="alert" className="text-xs text-destructive">{tv('consentConfirm')}</p> : null}
            </div>
            <div className="sm:col-span-2 sm:text-end"><Button type="submit" loading={m.isPending}>{t('createCustomer')}</Button></div>
          </form>
        </CardContent>
      </Card>
    </>
  );
}

export function DealerCommissions() {
  const t = useTranslations('dealer');
  const locale = useLocale();
  const { me } = useMe();
  const dealerId = me.memberships.find((m) => m.scope_type === 'dealer')?.scope_id ?? '';
  const customers = useQuery({ queryKey: ['dealer', 'customers'], queryFn: api.dealer.customers, select: (p) => p.items });
  const q = useQuery({ queryKey: ['dealer', 'commissions', dealerId], queryFn: () => api.dealer.commissions(dealerId), enabled: Boolean(dealerId), select: (p) => p.items });
  const tenantName = (id: string | null | undefined) => customers.data?.find((c) => c.id === id)?.name ?? '—';
  return (
    <>
      <PageHeader title={t('commissionsTitle')} description={t('commissionsSubtitle')} />
      <QueryView query={q} rows={3} empty={<EmptyState title={t('noCommissions')} />}>
        {(xs) => (
          <Table label={t('commissionsTitle')}>
            <THead><TR><TH>{t('period')}</TH><TH>{t('business')}</TH><TH className="text-end">{t('rate')}</TH><TH className="text-end">{t('amount')}</TH><TH>{t('status')}</TH></TR></THead>
            <TBody>
              {xs.map((c) => (
                <TR key={c.id}>
                  <TD className="tabular">{c.period_month?.slice(0, 7) ?? '—'}</TD>
                  <TD>{tenantName(c.tenant_id)}</TD>
                  <TD className="tabular text-end">{(c.rate_bps ?? 0) / 100}%</TD>
                  <TD className="tabular text-end">{formatPaise(c.amount_paise ?? 0, locale)}</TD>
                  <TD><Badge tone={c.status === 'paid' ? 'success' : c.status === 'approved' ? 'info' : 'neutral'}>{t.has(`commissionStatus.${c.status}`) ? t(`commissionStatus.${c.status}`) : c.status}</Badge></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}


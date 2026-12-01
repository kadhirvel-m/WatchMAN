'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { CheckCircle2, Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { Lead } from '@/lib/api/types';
import { emailSchema, normaliseIndianPhone } from '@/lib/validation/auth';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Stat } from '@/components/common/stat';
import { Time } from '@/components/common/time';
import { formatPaise } from '@/lib/utils';

export function DealerCustomers() {
  const t = useTranslations('dealer');
  const ta = useTranslations('admin.tenants');
  const locale = useLocale();
  const q = useQuery({ queryKey: ['dealer', 'customers'], queryFn: api.dealer.customers });
  return (
    <>
      <PageHeader title={t('customersTitle')} description={t('customersSubtitle')} />
      <QueryView query={q} rows={4} empty={<EmptyState title={t('noCustomers')} />}>
        {(xs) => (
          <>
            <div className="mb-4 grid gap-3 sm:grid-cols-3">
              <Stat label={t('customers')} value={xs.length} />
              <Stat label={t('cameras')} value={xs.reduce((s, c) => s + c.cameras, 0)} />
              <Stat label={t('mrr')} value={formatPaise(xs.reduce((s, c) => s + c.mrr_paise, 0), locale)} />
            </div>
            <Table label={t('customersTitle')}>
              <THead><TR><TH>{t('business')}</TH><TH>{t('vertical')}</TH><TH>{t('city')}</TH><TH className="text-end">{t('cameras')}</TH><TH className="text-end">{t('mrr')}</TH><TH>{t('status')}</TH><TH>{t('since')}</TH></TR></THead>
              <TBody>
                {xs.map((c) => (
                  <TR key={c.tenant_id}>
                    <TD className="font-medium">{c.name}</TD>
                    <TD>{ta(`verticals.${c.vertical}`)}</TD>
                    <TD>{c.city}</TD>
                    <TD className="tabular text-end">{c.cameras}</TD>
                    <TD className="tabular text-end">{formatPaise(c.mrr_paise, locale)}</TD>
                    <TD><Badge tone={c.status === 'active' ? 'success' : c.status === 'shadow' ? 'info' : 'warning'}>{ta(`statuses.${c.status}`)}</Badge></TD>
                    <TD><Time value={c.onboarded_at} mode="date" /></TD>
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

export const onboardSchema = z.object({
  business_name: z.string().trim().min(2, 'min').max(100, 'max'),
  vertical: z.enum(['jewellery', 'logistics']),
  city: z.string().trim().min(2, 'min').max(60, 'max'),
  owner_name: z.string().trim().min(2, 'min').max(80, 'max'),
  owner_phone: z.string().trim().refine((v) => normaliseIndianPhone(v) !== null, 'phone'),
  owner_email: z.union([z.literal(''), emailSchema]),
  cameras: z.coerce.number().int('integer').min(1, 'min').max(256, 'max'),
  plan_id: z.enum(['starter', 'pro', 'enterprise']),
  consent: z.literal(true, { error: 'consentConfirm' }),
});

export function DealerOnboard() {
  const t = useTranslations('dealer');
  const ta = useTranslations('admin.tenants');
  const tv = useTranslations('validation');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  type V = z.infer<typeof onboardSchema>;
  const form = useForm<V>({ resolver: zodResolver(onboardSchema) as never, defaultValues: { business_name: '', vertical: 'jewellery', city: '', owner_name: '', owner_phone: '', owner_email: '', cameras: 4, plan_id: 'pro', consent: false as unknown as true } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) => api.dealer.onboard({ business_name: v.business_name, vertical: v.vertical, city: v.city, owner_name: v.owner_name, owner_phone: normaliseIndianPhone(v.owner_phone)!, owner_email: v.owner_email || undefined, cameras: v.cameras, plan_id: v.plan_id }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['dealer', 'customers'] }),
    onError: (err) => toast.error(errMsg(err)),
  });
  if (m.isSuccess) {
    return (
      <>
        <PageHeader title={t('onboardTitle')} />
        <Card><CardContent className="grid justify-items-center gap-3 py-10 text-center">
          <CheckCircle2 className="size-10 text-success" aria-hidden />
          <p role="status" className="text-lg font-semibold">{t('onboarded', { name: m.data.name })}</p>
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
            <Field label={t('cameras')} required error={err('cameras', 1)}><Input type="number" min={1} max={256} {...form.register('cameras')} /></Field>
            <Field label={t('ownerName')} required error={err('owner_name', 2)}><Input {...form.register('owner_name')} /></Field>
            <Field label={t('ownerPhone')} required error={err('owner_phone')} description={t('ownerPhoneHint')}><Input type="tel" {...form.register('owner_phone')} /></Field>
            <Field label={t('ownerEmail')} error={err('owner_email')}><Input type="email" {...form.register('owner_email')} /></Field>
            <Field label={t('plan')}>
              <Select {...form.register('plan_id')}>
                <option value="starter">Starter</option>
                <option value="pro">Pro</option>
                <option value="enterprise">Enterprise</option>
              </Select>
            </Field>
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
  const q = useQuery({ queryKey: ['dealer', 'commissions'], queryFn: api.dealer.commissions });
  return (
    <>
      <PageHeader title={t('commissionsTitle')} description={t('commissionsSubtitle')} />
      <QueryView query={q} rows={3} empty={<EmptyState title={t('noCommissions')} />}>
        {(xs) => (
          <Table label={t('commissionsTitle')}>
            <THead><TR><TH>{t('period')}</TH><TH className="text-end">{t('customers')}</TH><TH className="text-end">{t('amount')}</TH><TH>{t('status')}</TH></TR></THead>
            <TBody>
              {xs.map((c) => (
                <TR key={c.id}>
                  <TD className="tabular">{c.period}</TD>
                  <TD className="tabular text-end">{c.customers}</TD>
                  <TD className="tabular text-end">{formatPaise(c.amount_paise, locale)}</TD>
                  <TD><Badge tone={c.status === 'paid' ? 'success' : c.status === 'approved' ? 'info' : 'neutral'}>{t(`commissionStatus.${c.status}`)}</Badge></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}

const leadSchema = z.object({
  name: z.string().trim().min(2, 'min').max(100, 'max'),
  city: z.string().trim().min(2, 'min').max(60, 'max'),
  vertical: z.enum(['jewellery', 'logistics']),
  phone: z.string().trim().refine((v) => normaliseIndianPhone(v) !== null, 'phone'),
});
const STAGES: Lead['stage'][] = ['new', 'contacted', 'demo', 'won', 'lost'];

export function DealerLeads() {
  const t = useTranslations('dealer');
  const ta = useTranslations('admin.tenants');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['dealer', 'leads'], queryFn: api.dealer.leads });
  const [open, setOpen] = useState(false);
  type V = z.infer<typeof leadSchema>;
  const form = useForm<V>({ resolver: zodResolver(leadSchema), defaultValues: { name: '', city: '', vertical: 'jewellery', phone: '' } });
  const e = form.formState.errors;
  const create = useMutation({
    mutationFn: (v: V) => api.dealer.createLead({ ...v, phone: normaliseIndianPhone(v.phone)! }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['dealer', 'leads'] }); form.reset(); setOpen(false); },
  });
  const stage = useMutation({
    mutationFn: (v: { id: string; stage: Lead['stage'] }) => api.dealer.updateLead(v.id, { stage: v.stage }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: ['dealer', 'leads'] });
      const prev = qc.getQueryData<Lead[]>(['dealer', 'leads']);
      qc.setQueryData<Lead[]>(['dealer', 'leads'], (xs) => xs?.map((l) => (l.id === v.id ? { ...l, stage: v.stage } : l)));
      return { prev };
    },
    onError: (_e, _v, ctx) => qc.setQueryData(['dealer', 'leads'], ctx?.prev),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['dealer', 'leads'] }),
  });
  return (
    <>
      <PageHeader
        title={t('leadsTitle')}
        description={t('leadsSubtitle')}
        actions={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild><Button><Plus aria-hidden /> {t('addLead')}</Button></DialogTrigger>
            <DialogContent title={t('addLead')} closeLabel={tc('close')}>
              <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
                <Field label={t('business')} required error={e.name ? tv(e.name.message ?? 'required', { n: 2 }) : undefined}><Input {...form.register('name')} /></Field>
                <Field label={t('city')} required error={e.city ? tv(e.city.message ?? 'required', { n: 2 }) : undefined}><Input {...form.register('city')} /></Field>
                <Field label={t('vertical')}>
                  <Select {...form.register('vertical')}>
                    <option value="jewellery">{ta('verticals.jewellery')}</option>
                    <option value="logistics">{ta('verticals.logistics')}</option>
                  </Select>
                </Field>
                <Field label={t('phone')} required error={e.phone ? tv('phone') : undefined}><Input type="tel" {...form.register('phone')} /></Field>
                <DialogFooter><Button type="submit" loading={create.isPending}>{tc('save')}</Button></DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        }
      />
      <QueryView query={q} rows={3} empty={<EmptyState title={t('noLeads')} />}>
        {(xs) => (
          <Table label={t('leadsTitle')}>
            <THead><TR><TH>{t('business')}</TH><TH>{t('city')}</TH><TH>{t('vertical')}</TH><TH>{t('added')}</TH><TH>{t('stage')}</TH></TR></THead>
            <TBody>
              {xs.map((l) => (
                <TR key={l.id}>
                  <TD className="font-medium">{l.name}{l.phone_last4 ? <span className="tabular block text-xs text-muted-foreground">••••{l.phone_last4}</span> : null}</TD>
                  <TD>{l.city}</TD>
                  <TD>{ta(`verticals.${l.vertical}`)}</TD>
                  <TD><Time value={l.created_at} mode="relative" /></TD>
                  <TD>
                    <Select aria-label={t('stageFor', { name: l.name })} value={l.stage} onChange={(e) => stage.mutate({ id: l.id, stage: e.target.value as Lead['stage'] })} className="h-9 w-32">
                      {STAGES.map((s) => <option key={s} value={s}>{t(`stages.${s}`)}</option>)}
                    </Select>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}

'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { BadgeCheck, Building2, Landmark, Lock, ShieldCheck } from 'lucide-react';
import { ApiError, patch } from '@/lib/api/client';
import { asNumber, asRecord, asString } from '@/lib/api/json';
import type { Dealer } from '@/lib/api/types';
import { emailSchema, normaliseIndianPhone } from '@/lib/validation/auth';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { DefinitionList } from '@/features/dealer-shared/components';
import { GSTIN_RE, PAN_RE } from '@/features/dealer-shared/model';
import { useDealer, useOnline } from '@/features/dealer-shared/queries';

export const dealerProfileSchema = z
  .object({
    name: z.string().trim().min(2, 'min').max(200, 'max'),
    legal_name: z.string().trim().max(200, 'max'),
    contact_email: z.union([z.literal(''), emailSchema]),
    contact_phone: z.string().trim().refine((v) => v === '' || normaliseIndianPhone(v) !== null, 'phone'),
    gstin: z.string().trim().toUpperCase().refine((v) => v === '' || GSTIN_RE.test(v), 'gstin'),
    pan: z.string().trim().toUpperCase().refine((v) => v === '' || PAN_RE.test(v), 'invalidFormat'),
  })
  .refine((v) => !v.gstin || !v.pan || v.gstin.slice(2, 12) === v.pan, { path: ['pan'], message: 'panMismatch' });
type V = z.infer<typeof dealerProfileSchema>;

export function DealerProfile() {
  const t = useTranslations('dealerProfile');
  const tv = useTranslations('validation');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const { can } = useMe();
  const online = useOnline();
  const q = useDealer();
  const [denied, setDenied] = useState(false);
  const [conflict, setConflict] = useState(false);
  const canEdit = can('admin:dealers') && !denied;
  const d = q.data;
  const form = useForm<V>({ resolver: zodResolver(dealerProfileSchema) as never, values: d ? toValues(d) : undefined });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) =>
      patch('/dealers/{id}', {
        params: { id: d?.id ?? '' },
        headers: d?.updated_at ? { 'If-Match': `"${d.updated_at}"` } : {},
        body: { name: v.name, ...(v.legal_name ? { legal_name: v.legal_name } : {}), ...(v.contact_email ? { contact_email: v.contact_email } : {}), ...(v.contact_phone ? { contact_phone_e164: normaliseIndianPhone(v.contact_phone)! } : {}), ...(v.gstin ? { gstin: v.gstin, state_code: v.gstin.slice(0, 2) } : {}), ...(v.pan ? { pan: v.pan } : {}) },
      }),
    onSuccess: () => { setConflict(false); toast.success(t('saved')); void qc.invalidateQueries({ queryKey: ['dealers'] }); },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      else if (err instanceof ApiError && err.isConflict) setConflict(true);
      else toast.error(errMsg(err));
    },
  });

  if (q.isPending) return <LoadingRegion><Skeleton className="mb-6 h-8 w-60" /><Skeleton className="h-72 rounded-xl" /></LoadingRegion>;
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!d) return <EmptyState icon={<Building2 />} title={t('none')} />;
  const meta = asRecord(d.metadata);
  const bank = asRecord(meta.bank);
  const err = (k: keyof V) => (e[k] ? (e[k]?.message === 'panMismatch' ? t('panMismatch') : tv(String(e[k]?.message ?? 'required'))) : undefined);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} meta={asString(meta.tier) ? <Badge tone="gold"><BadgeCheck aria-hidden /> {t('tier', { tier: asString(meta.tier) })}</Badge> : undefined} />
      {!canEdit ? (
        <p role="status" data-testid="profile-readonly" className="mb-4 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-[13px] text-warning"><Lock className="mt-0.5 size-4 shrink-0" aria-hidden /> {t('readOnly')}</p>
      ) : null}
      {conflict ? <p role="alert" className="mb-4 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-[13px] text-warning">{t('conflict')} <button type="button" className="font-medium underline" onClick={() => { setConflict(false); void q.refetch(); }}>{t('reload')}</button></p> : null}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Card>
          <CardHeader title={t('business')} description={t('businessHint')} icon={<Building2 />} />
          <CardContent>
            <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
              <fieldset disabled={!canEdit || !online} className="contents">
                <Field label={t('name')} error={err('name')}>{(p) => <Input {...p} {...form.register('name')} />}</Field>
                <Field label={t('legalName')} error={err('legal_name')}>{(p) => <Input {...p} {...form.register('legal_name')} />}</Field>
                <Field label={t('email')} error={err('contact_email')}>{(p) => <Input {...p} type="email" {...form.register('contact_email')} />}</Field>
                <Field label={t('phone')} error={err('contact_phone')}>{(p) => <Input {...p} type="tel" {...form.register('contact_phone')} />}</Field>
                <Field label="GSTIN" error={err('gstin')} hint={t('gstinHint')}>{(p) => <Input {...p} className="font-mono" autoCapitalize="characters" {...form.register('gstin')} />}</Field>
                <Field label="PAN" error={err('pan')} hint={t('panHint')}>{(p) => <Input {...p} className="font-mono" autoCapitalize="characters" {...form.register('pan')} />}</Field>
              </fieldset>
              {canEdit ? <div className="sm:col-span-2 sm:text-end"><Button type="submit" loading={m.isPending} disabled={!online || !form.formState.isDirty}>{t('save')}</Button></div> : null}
            </form>
          </CardContent>
        </Card>
        <div className="grid min-w-0 content-start gap-4">
          <Card>
            <CardHeader title={t('bank')} icon={<Landmark />} actions={bank.verified === true ? <Badge size="sm" tone="success"><ShieldCheck aria-hidden /> {t('verified')}</Badge> : null} />
            <CardContent>
              {asString(bank.account_last4) ? (
                <DefinitionList items={[
                  { label: t('accountName'), value: asString(bank.account_name) },
                  { label: t('account'), value: <span className="font-mono">••••{asString(bank.account_last4)}</span> },
                  { label: 'IFSC', value: <span className="font-mono">{asString(bank.ifsc)}</span> },
                  { label: t('bankName'), value: asString(bank.bank_name) },
                ]} />
              ) : <p className="text-[13px] text-warning">{t('noBank')}</p>}
              <p className="mt-3 text-xs text-muted-foreground">{t('bankChange')}</p>
              <Link href="/dealer/support?new=1" className={buttonVariants({ size: 'xs', variant: 'secondary', className: 'mt-2' })}>{t('requestChange')}</Link>
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('terms')} />
            <CardContent>
              <DefinitionList items={[
                { label: t('commission'), value: d.default_commission_bps != null ? `${d.default_commission_bps / 100}%` : null },
                { label: t('status'), value: d.status },
                { label: t('since'), value: d.created_at?.slice(0, 10) },
                { label: t('techs'), value: asNumber(meta.certified_techs) ?? null },
              ]} />
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}

function toValues(d: Dealer): V {
  return { name: d.name ?? '', legal_name: d.legal_name ?? '', contact_email: d.contact_email ?? '', contact_phone: d.contact_phone_e164?.replace(/^\+91/, '') ?? '', gstin: d.gstin ?? '', pan: d.pan ?? '' };
}

'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, Handshake } from 'lucide-react';
import { ApiError, api } from '@/lib/api/client';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { useErrorMessage } from '@/components/ds/states';
import { useMe } from '@/components/common/me-context';
import { ConflictNotice, NativeSelect, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { optionalEmail, optionalGstin, optionalPhone, stateFromGstin, toE164 } from '@/features/admin-shared/validation';
import type { Dealer } from './dealer-data';

export const MAX_COMMISSION_BPS = 3000;
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export const dealerSchema = z
  .object({
    name: z.string().trim().min(2, 'required').max(120, 'tooLong'),
    legal_name: z.string().trim().max(200, 'tooLong'),
    gstin: optionalGstin,
    pan: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => v === '' || PAN_RE.test(v), 'pan'),
    contact_email: optionalEmail,
    contact_phone: optionalPhone,
    commission_pct: z.coerce.number<string | number>().min(0, 'rate').max(MAX_COMMISSION_BPS / 100, 'rate'),
    status: z.enum(['active', 'suspended', 'terminated']),
  })
  .refine((v) => !v.gstin || !v.pan || v.gstin.slice(2, 12) === v.pan, { path: ['pan'], message: 'panMismatch' });
export type DealerFormValues = z.input<typeof dealerSchema>;

const toBody = (v: z.output<typeof dealerSchema>) => ({
  name: v.name,
  default_commission_bps: Math.round(v.commission_pct * 100),
  status: v.status,
  ...(v.legal_name ? { legal_name: v.legal_name } : {}),
  ...(v.gstin ? { gstin: v.gstin, state_code: stateFromGstin(v.gstin) } : {}),
  ...(v.pan ? { pan: v.pan } : {}),
  ...(v.contact_email ? { contact_email: v.contact_email } : {}),
  ...(v.contact_phone ? { contact_phone_e164: toE164(v.contact_phone) } : {}),
});

/** Create (no `dealer`) or edit a dealer. Commission is entered in % and stored in basis points. */
export function DealerForm({ dealer, onDone }: { dealer?: Dealer; onDone?: () => void }) {
  const t = useTranslations('dealersAdmin.form');
  const tc = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const { can } = useMe();
  const form = useForm<DealerFormValues, unknown, z.output<typeof dealerSchema>>({
    resolver: zodResolver(dealerSchema),
    defaultValues: {
      name: dealer?.name ?? '',
      legal_name: dealer?.legal_name ?? '',
      gstin: dealer?.gstin ?? '',
      pan: dealer?.pan ?? '',
      contact_email: dealer?.contact_email ?? '',
      contact_phone: dealer?.contact_phone_e164?.replace(/^\+91/, '') ?? '',
      commission_pct: (dealer?.default_commission_bps ?? 1500) / 100,
      status: (dealer?.status as 'active' | 'suspended' | 'terminated' | undefined) ?? 'active',
    },
  });
  const m = useMutation({
    mutationFn: (v: z.output<typeof dealerSchema>) => (dealer?.id ? api.admin.updateDealer(dealer.id, toBody(v)) : api.admin.createDealer(toBody(v))),
    onSuccess: (x) => {
      void qc.invalidateQueries({ queryKey: ['dealers'] });
      toast.success(dealer ? t('saved', { name: x.name ?? '' }) : t('created', { name: x.name ?? '' }));
      if (dealer) onDone?.();
      else router.push(`/admin/dealers/${x.id}`);
    },
    onError: (e) => {
      if (!(e instanceof ApiError && e.isConflict)) toast.error(errMsg(e));
    },
  });
  const err = (k: keyof DealerFormValues) => {
    const msg = form.formState.errors[k]?.message;
    return msg ? t(`errors.${msg}`, { max: MAX_COMMISSION_BPS / 100 }) : undefined;
  };
  const r = form.register;
  const canWrite = can('admin:dealers');
  const conflict = m.error instanceof ApiError && m.error.isConflict;
  return (
    <form noValidate onSubmit={form.handleSubmit((v) => m.mutate(v))} className="grid gap-4" data-testid="dealer-form">
      <WriteGuard canWrite={canWrite} />
      {conflict ? (
        <ConflictNotice
          onReload={() => {
            m.reset();
            void qc.invalidateQueries({ queryKey: ['dealers'] });
          }}
        />
      ) : null}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t('name')} error={err('name')} className="sm:col-span-2">
          {(p) => <Input {...p} {...r('name')} />}
        </Field>
        <Field label={t('legalName')} error={err('legal_name')}>
          {(p) => <Input {...p} {...r('legal_name')} />}
        </Field>
        <Field label={t('status')}>
          {(p) => (
            <NativeSelect {...p} {...r('status')}>
              <option value="active">{t('statuses.active')}</option>
              <option value="suspended">{t('statuses.suspended')}</option>
              <option value="terminated">{t('statuses.terminated')}</option>
            </NativeSelect>
          )}
        </Field>
        <Field label={t('gstin')} error={err('gstin')}>
          {(p) => <Input {...p} {...r('gstin')} maxLength={15} className="uppercase" />}
        </Field>
        <Field label={t('pan')} hint={t('panHint')} error={err('pan')}>
          {(p) => <Input {...p} {...r('pan')} maxLength={10} className="uppercase" />}
        </Field>
        <Field label={t('email')} error={err('contact_email')}>
          {(p) => <Input {...p} type="email" {...r('contact_email')} />}
        </Field>
        <Field label={t('phone')} error={err('contact_phone')}>
          {(p) => <Input {...p} type="tel" {...r('contact_phone')} leading={<span className="text-xs text-faint">+91</span>} />}
        </Field>
        <Field label={t('rate')} hint={t('rateHint', { max: MAX_COMMISSION_BPS / 100 })} error={err('commission_pct')}>
          {(p) => <Input {...p} type="number" step="0.25" min={0} max={MAX_COMMISSION_BPS / 100} inputMode="decimal" {...r('commission_pct')} trailing={<span className="text-xs text-faint">%</span>} />}
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        {dealer ? (
          <Button variant="secondary" onClick={onDone}>
            {tc('cancel')}
          </Button>
        ) : (
          <Link href="/admin/dealers" className={buttonVariants({ variant: 'secondary' })}>
            {tc('cancel')}
          </Link>
        )}
        <Button type="submit" loading={m.isPending} disabled={!online || !canWrite} data-testid="dealer-save">
          {dealer ? tc('save') : t('create')}
        </Button>
      </div>
    </form>
  );
}

export function DealerNew() {
  const t = useTranslations('dealersAdmin.form');
  const tk = useTranslations('adminKit');
  return (
    <div data-testid="dealer-new">
      <PageHeader
        title={t('newTitle')}
        description={t('newSubtitle')}
        actions={
          <Link href="/admin/dealers" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            <ArrowLeft aria-hidden className="rtl:rotate-180" />
            {tk('back')}
          </Link>
        }
      />
      <Card className="max-w-3xl">
        <CardHeader title={t('details')} icon={<Handshake />} />
        <CardContent>
          <DealerForm />
        </CardContent>
      </Card>
    </div>
  );
}

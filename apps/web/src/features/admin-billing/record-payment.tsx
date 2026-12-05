'use client';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { IndianRupee } from 'lucide-react';
import { api } from '@/lib/api/client';
import { MANUAL_PAYMENT_METHODS, type Invoice } from '@/lib/api/types';
import { formatPaise } from '@/lib/utils';
import { Button } from '@/components/ds/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { useErrorMessage } from '@/components/ds/states';
import { NativeSelect, useOnline } from '@/features/admin-shared/components';

export const outstandingOf = (i: Pick<Invoice, 'total_paise' | 'amount_paid_paise'>) => Math.max(0, (i.total_paise ?? 0) - (i.amount_paid_paise ?? 0));
export const PAYABLE = ['issued', 'partially_paid', 'overdue'];

export const paymentSchema = (max: number) =>
  z.object({
    amount: z.coerce
      .number<string | number>()
      .positive('amount')
      .refine((v) => Math.round(v * 100) <= max, 'tooMuch'),
    method: z.enum(MANUAL_PAYMENT_METHODS),
    reference: z.string().trim().min(3, 'reference').max(80, 'reference'),
    paid_at: z.string().min(1, 'date'),
    note: z.string().trim().max(500),
  });

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
/** Noon IST of the chosen day, but never in the future (a payment received today, before noon IST). */
const paidAtIso = (day: string) => new Date(Math.min(Date.parse(`${day}T12:00:00+05:30`), Date.now())).toISOString();

/** Record an offline payment (UPI / NEFT / cheque / cash) against an issued invoice. */
export function RecordPaymentButton({ invoice, customer, size = 'xs' }: { invoice: Invoice; customer: string; size?: 'xs' | 'sm' }) {
  const t = useTranslations('invoicing.payment');
  const tc = useTranslations('common');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const max = outstandingOf(invoice);
  const schema = paymentSchema(max);
  type V = z.input<typeof schema>;
  const form = useForm<V, unknown, z.output<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { amount: max / 100, method: 'upi', reference: '', paid_at: today(), note: '' } });
  const m = useMutation({
    mutationFn: (v: z.output<typeof schema>) =>
      api.admin.recordPayment(invoice.id ?? '', { amount_paise: Math.round(v.amount * 100), method: v.method, reference: v.reference, paid_at: paidAtIso(v.paid_at), ...(v.note ? { note: v.note } : {}) }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['invoices'] });
      void qc.invalidateQueries({ queryKey: ['payments'] });
      void qc.invalidateQueries({ queryKey: ['tenants'] });
      toast.success(t('recorded', { n: r.invoice.number ?? '' }));
      setOpen(false);
      form.reset();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const err = (k: keyof V) => {
    const msg = form.formState.errors[k]?.message;
    return msg ? t(`errors.${msg}`, { max: formatPaise(max, locale) }) : undefined;
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button size={size} variant="secondary" onClick={() => setOpen(true)} data-testid="record-payment" aria-label={t('for', { n: invoice.number ?? '', name: customer })}>
        <IndianRupee aria-hidden />
        {t('record')}
      </Button>
      <DialogContent>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <DialogHeader title={t('title', { n: invoice.number ?? '' })} description={t('subtitle', { name: customer, amount: formatPaise(max, locale) })} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('amount')} error={err('amount')}>
              {(p) => <Input {...p} type="number" step="0.01" min={0} inputMode="decimal" {...form.register('amount')} leading={<span className="text-xs text-faint">₹</span>} />}
            </Field>
            <Field label={t('method')}>
              {(p) => (
                <NativeSelect {...p} {...form.register('method')}>
                  {MANUAL_PAYMENT_METHODS.map((x) => (
                    <option key={x} value={x}>
                      {t(`methods.${x}`)}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <Field label={t('reference')} hint={t('referenceHint')} error={err('reference')}>
              {(p) => <Input {...p} {...form.register('reference')} />}
            </Field>
            <Field label={t('date')} error={err('paid_at')}>
              {(p) => <Input {...p} type="date" max={today()} {...form.register('paid_at')} />}
            </Field>
            <Field label={t('note')} className="sm:col-span-2">
              {(p) => <Textarea {...p} rows={2} {...form.register('note')} />}
            </Field>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {tc('cancel')}
            </Button>
            <Button type="submit" loading={m.isPending} disabled={!online} data-testid="record-payment-save">
              {t('record')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

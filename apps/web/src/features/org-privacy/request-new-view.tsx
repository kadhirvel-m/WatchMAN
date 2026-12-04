'use client';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Send } from 'lucide-react';
import { api } from '@/lib/api/client';
import { normaliseIndianPhone } from '@/lib/validation/auth';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useStaffList } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { BackLink, FormSection, GatedButton, useEnumLabel, useFieldError } from '@/features/org-shared/ui';
import { CHANNELS, REQUEST_TYPES, SUBJECTS } from './shared';

export const requestSchema = z
  .object({
    request_type: z.enum(REQUEST_TYPES),
    subject_type: z.enum(SUBJECTS),
    received_via: z.enum(CHANNELS),
    subject_name: z.string().trim().min(2, 'min').max(200, 'max'),
    phone: z.string().trim(),
    staff_id: z.string(),
    description: z.string().trim().max(5000, 'max'),
  })
  .superRefine((v, ctx) => {
    if (v.phone && !normaliseIndianPhone(v.phone)) ctx.addIssue({ code: 'custom', path: ['phone'], message: 'phone' });
    if (v.subject_type === 'staff' && !v.staff_id) ctx.addIssue({ code: 'custom', path: ['staff_id'], message: 'required' });
  });
type RequestForm = z.infer<typeof requestSchema>;

export function PrivacyRequestNewView() {
  const t = useTranslations('dataRequests.new');
  const typeLabel = useEnumLabel('dataRequests.type');
  const viaLabel = useEnumLabel('dataRequests.via');
  const subjectLabel = useEnumLabel('dataRequests.subject');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fe = useFieldError();
  const gate = useWriteGate('privacy:manage');
  const staff = useStaffList();
  const form = useForm<RequestForm>({ resolver: zodResolver(requestSchema), defaultValues: { request_type: 'access', subject_type: 'visitor', received_via: 'paper', subject_name: '', phone: '', staff_id: '', description: '' } });
  const e = form.formState.errors;
  const subject = useWatch({ control: form.control, name: 'subject_type' });
  const type = useWatch({ control: form.control, name: 'request_type' });
  const create = useMutation({
    mutationFn: (v: RequestForm) =>
      api.createDataRequest({
        request_type: v.request_type,
        subject_type: v.subject_type,
        received_via: v.received_via,
        subject_name: v.subject_name,
        ...(v.phone ? { subject_phone_e164: normaliseIndianPhone(v.phone) ?? v.phone } : {}),
        ...(v.subject_type === 'staff' && v.staff_id ? { subject_staff_id: v.staff_id } : {}),
        ...(v.description ? { description: v.description } : {}),
      }),
    onSuccess: (d) => {
      toast.success(t('logged'));
      void qc.invalidateQueries({ queryKey: ['data-requests'] });
      router.push(`/privacy/${d.id}`);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const sel = (name: 'request_type' | 'subject_type' | 'received_via', opts: readonly string[], label: (v: string) => string) => (
    <Field label={t(name)}>
      {(p) => <Controller control={form.control} name={name} render={({ field }) => <Select id={p.id} value={field.value} onValueChange={field.onChange} options={opts.map((o) => ({ value: o, label: label(o) }))} />} />}
    </Field>
  );
  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/privacy">{t('back')}</BackLink>
        <PageHeader title={t('title')} description={t('subtitle')} />
      </div>
      <form noValidate onSubmit={form.handleSubmit((v) => create.mutate(v))}>
        <Card>
          <CardContent className="py-5">
            <FormSection title={t('what')} description={t('whatHint')}>
              <div className="grid gap-4 sm:grid-cols-3">
                {sel('request_type', REQUEST_TYPES, typeLabel)}
                {sel('subject_type', SUBJECTS, subjectLabel)}
                {sel('received_via', CHANNELS, viaLabel)}
              </div>
              <p className="text-xs text-muted-foreground">{t(`typeHint.${type}`)}</p>
            </FormSection>
            <FormSection title={t('who')} description={t('whoHint')}>
              {subject === 'staff' ? (
                <Field label={t('staff')} error={fe(e.staff_id)}>
                  {(p) => (
                    <Controller
                      control={form.control}
                      name="staff_id"
                      render={({ field }) => (
                        <Select
                          id={p.id}
                          value={field.value || undefined}
                          placeholder={t('staffPlaceholder')}
                          onValueChange={(v) => {
                            field.onChange(v);
                            const s = (staff.data ?? []).find((x) => x.id === v);
                            if (s?.full_name && !form.getValues('subject_name')) form.setValue('subject_name', s.full_name);
                          }}
                          options={(staff.data ?? []).map((s) => ({ value: s.id ?? '', label: `${s.full_name ?? ''}${s.employee_code ? ` · ${s.employee_code}` : ''}` }))}
                        />
                      )}
                    />
                  )}
                </Field>
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('name')} error={fe(e.subject_name)}>{(p) => <Input {...p} {...form.register('subject_name')} />}</Field>
                <Field label={t('phone')} hint={t('phoneHint')} error={fe(e.phone)}>{(p) => <Input {...p} type="tel" leading={<span className="text-xs">+91</span>} {...form.register('phone')} />}</Field>
              </div>
              <Field label={t('description')} hint={t('descriptionHint')} error={fe(e.description)}>{(p) => <Textarea {...p} rows={4} {...form.register('description')} />}</Field>
            </FormSection>
          </CardContent>
        </Card>
        <p className="mt-3 text-xs text-faint">{t('deadline')}</p>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => router.push('/privacy')}>{t('cancel')}</Button>
          <GatedButton gate={gate} type="submit" loading={create.isPending} data-testid="log-request">
            <Send aria-hidden />
            {t('submit')}
          </GatedButton>
        </div>
      </form>
    </div>
  );
}
